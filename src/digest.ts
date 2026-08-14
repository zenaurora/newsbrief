import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DATA_DIR, DIGEST_DIR, sources } from "./config";
import { FileDraftCache, generateDraft, humanizeDraft } from "./drafting";
import { scoreAiFlavor } from "./humanize";
import { markDigested, pendingItems } from "./store";

/** 只汇总最近 36 小时内新抓到的内容（按 fetched_at 算，发布时间上限在 store 里另有兜底） */
const SINCE_HOURS = 36;
/**
 * 每份日报的候选上限。历史运行中 racing 多次正好取满旧上限 80，说明它会截断正常流量；
 * 分批生成后单次上下文不再随总数无限增长，默认提高到 120，同时保留成本控制开关。
 */
const configuredMaxItems = Number.parseInt(process.env.NEWSBRIEF_MAX_ITEMS ?? "120", 10);
const MAX_ITEMS = Number.isFinite(configuredMaxItems) && configuredMaxItems > 0
  ? configuredMaxItems
  : 120;
/** 是否开启第二遍「人味改写」（会多一次 LLM 调用） */
const ENABLE_HUMANIZE = true;
/** 已通过链接/结构校验的阶段性输出可跨进程复用，避免后续阶段失败后从头付费。 */
const draftCache = new FileDraftCache(resolve(DATA_DIR, "draft-cache"));

export async function digestAll(): Promise<void> {
  mkdirSync(DIGEST_DIR, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const allowOverwrite = process.env.NEWSBRIEF_OVERWRITE_DIGEST === "1";

  for (const topic of sources.topics) {
    const outPath = resolve(DIGEST_DIR, `${today}-${topic.id}.md`);
    // 同一天手动重跑时，库存里通常只剩第一次运行后新抓到的增量；直接生成会用
    // 这小批增量覆盖完整日报。默认保护已有文件，需要重做时显式开启覆盖。
    if (existsSync(outPath) && !allowOverwrite) {
      console.log(`  - [${topic.id}] 今日日报已存在，跳过（设置 NEWSBRIEF_OVERWRITE_DIGEST=1 可重做）`);
      continue;
    }

    const items = pendingItems(topic.id, SINCE_HOURS, MAX_ITEMS);
    if (items.length === 0) {
      console.log(`  - [${topic.id}] 没有新内容，跳过`);
      continue;
    }
    console.log(`  … [${topic.id}] ${items.length} 条待汇总，调用 DeepSeek`);
    try {
      // ① 生成草稿。大批次先分批，避免高推理模式把正文挤出 completion 预算。
      const draft = await generateDraft(topic.name, items, undefined, { cache: draftCache });
      console.log(`  … [${topic.id}] 草稿已生成，调用 DeepSeek 人味改写`);
      const before = scoreAiFlavor(draft);

      // ② 人味改写（第二遍）。每块都会校验链接和标题结构，失败的块保留原稿。
      let body = draft;
      if (ENABLE_HUMANIZE) {
        try {
          body = await humanizeDraft(draft);
        } catch (error) {
          console.warn(`  ! [${topic.id}] 人味改写失败，保留草稿: ${error instanceof Error ? error.message : error}`);
        }
      }

      // ③ 本地校验：打分并记录改写前后的效果
      const after = scoreAiFlavor(body);
      console.log(
        `  ✎ [${topic.id}] 去AI味: ${before.score} → ${after.score} 分` +
          (after.hits.length ? `（残留: ${after.hits.slice(0, 3).join("、")}）` : ""),
      );

      const header = `# ${topic.name} 日报 · ${today}\n\n> 由 newsbrief 自动生成，共筛选自 ${items.length} 条原始资讯\n\n`;
      const footer = `\n\n---\n\n*去 AI 味评分 ${after.score}/100（改写前 ${before.score}）· 检测引擎 ${after.metrics.engineScore}/${after.metrics.engineLabel} · 句长节奏 σ=${after.metrics.burstiness}*\n`;
      await Bun.write(outPath, header + body + footer);
      markDigested(items);
      console.log(`  ✓ [${topic.id}] 日报已生成: ${outPath}`);
    } catch (error) {
      // 不写文件也不标记；下一次运行可在修正配置后完整重试。
      console.warn(`  ✗ [${topic.id}] 日报未生成，下次重试: ${error instanceof Error ? error.message : error}`);
    }
  }
}
