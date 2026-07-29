import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DIGEST_DIR, sources } from "./config";
import { chat } from "./llm";
import { HUMANIZE_SYSTEM, scoreAiFlavor } from "./humanize";
import { markDigested, pendingItems } from "./store";
import type { FeedItem } from "./types";

/** 只汇总最近 36 小时内新抓到的内容（按 fetched_at 算，发布时间上限在 store 里另有兜底） */
const SINCE_HOURS = 36;
/** 每份日报最多喂给 LLM 的条数，控制 token 成本 */
const MAX_ITEMS = 80;
/** 是否开启第二遍「人味改写」（会多一次 LLM 调用） */
const ENABLE_HUMANIZE = true;

const SYSTEM_PROMPT = `你是一位资讯编辑，负责把原始资讯条目整理成一份高质量的中文日报。要求：

1. **筛选**：剔除低价值内容（水贴、重复报道、纯提问、广告）。同一事件多源报道只保留一条，链接选最权威的源。
2. **分类**：按内容性质分成若干小节（如「重要新闻」「版本与更新」「值得一读」等，根据实际内容灵活定小节名）。
3. **摘要**：每条输出格式为 \`- **[标题](链接)** — 中文摘要\`。摘要要让读者**不点开链接就知道发生了什么**：具体改了什么、怎么做到的、结论或争议点是什么，一般 2~4 句，重要或信息量大的条目可以更长。只能基于原始摘要已有的信息，绝不编造；原始摘要本身没内容的（比如只有一个链接），就老实写短，不要用「可以去看看 / 值得一读」这种空话凑数。英文标题翻译成中文，括号保留关键英文术语。
4. 开头写 3~5 行「今日速览」，概括当天最重要的事。
5. 结尾附一段【小红书草稿】：挑当天最有传播点的 1 个话题，写一段小红书风格的短文案（带 emoji、口语化、带 3~5 个话题标签），方便人工审核后直接发布。
6. 如果当天内容整体乏善可陈，如实说明，不要硬凑。直接输出 Markdown 正文，不要用代码块包裹。
7. **语言要像人写的，避免 AI 腔**：不用「值得注意的是 / 综上所述 / 总的来说 / 在当今…时代 / 赋能 / 助力 / 打造」等套话；不用「不仅仅是…更是…」「从…到…」这类排比和滥用的破折号；结尾不要「未来可期 / 值得期待」这类空洞升华。句子长短错落，能给具体数字 / 版本号 / 人名就给，不要空泛概括；英文术语翻译得地道，不像机翻。
8. **语域：不端着的书面语**：正文摘要用陈述句转述事实，不对读者喊话——不用「你 / 你们 / 自己去 / 教你 / 省得你」这类称呼读者的写法，也不用「可以去看看 / 围观 / 捣鼓 / 搞了个」这种过度口语化的词；说适用对象时用「适合嵌入式开发者」这种第三人称表述。【小红书草稿】除外，那一节保持口语。`;

function itemsToPrompt(topicName: string, items: FeedItem[]): string {
  const lines = items.map((it, i) => {
    const date = it.publishedAt.slice(0, 16).replace("T", " ");
    return `${i + 1}. [${it.sourceName}] ${it.title}\n   链接: ${it.link}\n   时间: ${date}\n   摘要: ${it.summary || "(无)"}`;
  });
  return `主题：${topicName}\n以下是过去一天采集到的 ${items.length} 条原始资讯，请整理成日报：\n\n${lines.join("\n\n")}`;
}

export async function digestAll(): Promise<void> {
  mkdirSync(DIGEST_DIR, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);

  for (const topic of sources.topics) {
    const items = pendingItems(topic.id, SINCE_HOURS, MAX_ITEMS);
    if (items.length === 0) {
      console.log(`  - [${topic.id}] 没有新内容，跳过`);
      continue;
    }
    console.log(`  … [${topic.id}] ${items.length} 条待汇总，调用 DeepSeek`);
    // ① 生成草稿
    const draft = (await chat(SYSTEM_PROMPT, itemsToPrompt(topic.name, items))).trim();
    if (!draft) {
      // 不写文件也不标记，留到下次重试，避免这批内容被静默消耗掉
      console.warn(`  ✗ [${topic.id}] LLM 返回空内容，跳过，下次重试`);
      continue;
    }
    const before = scoreAiFlavor(draft);

    // ② 人味改写（第二遍）；改写返回空则退回草稿，不丢内容
    let body = draft;
    if (ENABLE_HUMANIZE) {
      const humanized = (await chat(HUMANIZE_SYSTEM, draft)).trim();
      if (humanized) body = humanized;
      else console.warn(`  ! [${topic.id}] 人味改写返回空，保留草稿`);
    }

    // ③ 本地校验：打分并记录改写前后的效果
    const after = scoreAiFlavor(body);
    console.log(
      `  ✎ [${topic.id}] 去AI味: ${before.score} → ${after.score} 分` +
        (after.hits.length ? `（残留: ${after.hits.slice(0, 3).join("、")}）` : ""),
    );

    const outPath = resolve(DIGEST_DIR, `${today}-${topic.id}.md`);
    const header = `# ${topic.name} 日报 · ${today}\n\n> 由 newsbrief 自动生成，共筛选自 ${items.length} 条原始资讯\n\n`;
    const footer = `\n\n---\n\n*去 AI 味评分 ${after.score}/100（改写前 ${before.score}）· 检测引擎 ${after.metrics.engineScore}/${after.metrics.engineLabel} · 句长节奏 σ=${after.metrics.burstiness}*\n`;
    await Bun.write(outPath, header + body + footer);
    markDigested(items);
    console.log(`  ✓ [${topic.id}] 日报已生成: ${outPath}`);
  }
}
