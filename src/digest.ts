import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DIGEST_DIR, sources } from "./config";
import { chatDetailed, isCompleteFinishReason, type ChatResult } from "./llm";
import { HUMANIZE_SYSTEM, scoreAiFlavor } from "./humanize";
import { markDigested, pendingItems } from "./store";
import type { FeedItem } from "./types";

/** 只汇总最近 36 小时内新抓到的内容（按 fetched_at 算，发布时间上限在 store 里另有兜底） */
const SINCE_HOURS = 36;
/** 每份日报最多喂给 LLM 的条数，控制 token 成本 */
const MAX_ITEMS = 80;
/** 单次编辑最多处理的原始条目数；多批草稿会在最后一次调用中合并去重。 */
const ITEMS_PER_BATCH = 24;
/** 所有文章材料的总字符预算；按条目均分，避免长文挤掉后面的资讯 */
const SOURCE_TEXT_BUDGET = 72_000;
/** 单篇文章最多送入模型的字符数 */
const SOURCE_TEXT_MAX_PER_ITEM = 4000;
/** 是否开启第二遍「人味改写」（会多一次 LLM 调用） */
const ENABLE_HUMANIZE = true;
/** 人味改写按 Markdown 段落分块，避免整篇日报再撞 completion 上限。 */
const HUMANIZE_CHUNK_CHARS = 7000;

export const SYSTEM_PROMPT = `你是一位真正读完信源再动笔的资讯编辑，负责把抓取到的原文材料整理成一份高信息密度的中文日报。目标不是复述标题，而是让读者在几十秒内理解事情的来龙去脉，以及它为什么值得关注。

要求：

1. **筛选**：剔除低价值内容（水贴、重复报道、纯提问、广告）。同一事件多源报道合并成一条，链接选最权威的源。质量优先于数量，不要为了多收录几条而把摘要压成空泛的一句话。
2. **分类**：按内容性质分成若干小节（如「重要新闻」「版本与更新」「值得一读」等，根据实际内容灵活定小节名）。
3. **每条都要回答“所以发生了什么”**：输出格式为 \`- **[标题](链接)** — 中文摘要\`，通常写 2~4 个简洁而完整的句子，约 100~260 个汉字。根据材料类型选取信息，不机械套模板：
   - 新闻/赛事：先交代必要背景，再写发生了什么、关键过程、结果及后续影响。
   - 技术提案/版本更新：写清现有设计或过去的选择、具体痛点、新方案改了什么、与旧方案的关键区别、当前进展及代价。
   - 分析/评论文章：明确区分可核实事实与作者观点，写出作者针对什么问题提出了什么判断、用了什么依据、得出什么结论。
   - 产品/性能改进：说明为谁、针对哪个问题做了什么优化，方法、指标、限制和结果分别是什么。
4. **保留有解释力的历史与争论**：材料若提到方案反复、历史争议或设计回摆，要把这条线写出来。比如材料讨论 Move trait 与 Pin，就应说明二者职责有何不同、当初为什么选择 Pin、现在为什么重新讨论 Move；材料没有提供的环节就不要凭常识补写。
5. **忠于原文证据**：输入中的“文章正文”是从源页面抽取的原文材料，“feed/API 摘要”是抓不到正文时的退路。只能使用材料明确给出的事实、因果、背景、数字和观点；不得借助印象补齐缺失信息，不得把作者的推测写成事实。正文可能混入导航、相关推荐或版权文字，要识别并忽略。材料不足时就写短或舍弃，不用「可以去看看 / 值得一读」凑数。
6. 英文标题翻译成自然中文，括号保留理解内容所必需的英文术语。不要逐句翻译或大段照抄，要准确还原原文的意思、论证关系和语气。
7. 开头写 3~5 行「今日速览」，只概括当天最重要的变化及其意义，不重复标题清单。
8. 如果当天内容整体乏善可陈，如实说明，不要硬凑。直接输出 Markdown 正文，不要用代码块包裹。
9. **语言要像人写的，避免 AI 腔**：不用「值得注意的是 / 综上所述 / 总的来说 / 在当今…时代 / 赋能 / 助力 / 打造」等套话；不用「不仅仅是…更是…」「从…到…」这类排比和滥用的破折号；结尾不要「未来可期 / 值得期待」这类空洞升华。句子长短错落，能给具体数字、版本号、人名就给，不要空泛概括。
10. **语域：不端着的书面语**：正文摘要用陈述句转述事实，不对读者喊话，不用「你 / 你们 / 自己去 / 教你 / 省得你」，也不用「可以去看看 / 围观 / 捣鼓 / 搞了个」等过度口语化词汇；说适用对象时用「适合嵌入式开发者」这类第三人称表述。`;

const BATCH_SYSTEM_PROMPT = `${SYSTEM_PROMPT}

这是同一份日报的一个分批编辑任务。只输出本批中有价值的 Markdown 条目和必要的小节；不要写「今日速览」，也不要为其他批次补内容。每一条都必须保留原始链接，后续会由另一位编辑统一合并、去重和写速览。`;

const MERGE_SYSTEM_PROMPT = `${SYSTEM_PROMPT}

下面给出的是同一主题的多批候选草稿，已经基于原始材料写成。请将它们合并为一份完整日报：跨批次去重、保留信息最充分和链接最权威的一条、重组小节，并写一段「今日速览」。不得补充候选草稿中没有的事实；不要遗漏任何仍有信息价值的条目。`;

export function itemsToPrompt(topicName: string, items: FeedItem[]): string {
  const perItemBudget = Math.min(
    SOURCE_TEXT_MAX_PER_ITEM,
    Math.max(800, Math.floor(SOURCE_TEXT_BUDGET / Math.max(items.length, 1))),
  );
  const lines = items.map((it, i) => {
    const date = it.publishedAt.slice(0, 16).replace("T", " ");
    const sourceText = it.summary.trim();
    const truncated = sourceText.length > perItemBudget;
    const material = sourceText.slice(0, perItemBudget);
    const materialKind = it.contentKind === "article" ? "文章正文" : "feed/API 摘要";
    const materialLabel = `${materialKind}${truncated ? `（前 ${perItemBudget} 字符节选）` : ""}`;
    return `${i + 1}. [${it.sourceName}] ${it.title}\n   链接: ${it.link}\n   时间: ${date}\n   ${materialLabel}: ${material || "(无可用材料)"}`;
  });
  return `主题：${topicName}\n以下是过去一天采集到的 ${items.length} 条原始资讯，请整理成日报：\n\n${lines.join("\n\n")}`;
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

function usageLabel(result: ChatResult): string {
  const usage = result.usage;
  const tokens = usage
    ? `，输入 ${usage.prompt_tokens ?? "?"} / 输出 ${usage.completion_tokens ?? "?"} / 合计 ${usage.total_tokens ?? "?"} tokens`
    : "";
  return `finish_reason=${result.finishReason ?? "未返回"}${tokens}`;
}

async function completeChat(label: string, system: string, user: string): Promise<string> {
  const result = await chatDetailed(system, user);
  console.log(`    ↳ ${label}: ${usageLabel(result)}`);
  if (!isCompleteFinishReason(result.finishReason)) {
    throw new Error(`${label} 未完整结束（finish_reason=${result.finishReason}）`);
  }
  const content = result.content.trim();
  if (!content) throw new Error(`${label} 返回空内容`);
  return content;
}

function splitMarkdown(text: string, maxChars: number): string[] {
  const blocks = text.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  const result: string[] = [];
  let current = "";
  for (const block of blocks) {
    const candidate = current ? `${current}\n\n${block}` : block;
    if (current && candidate.length > maxChars) {
      result.push(current);
      current = block;
    } else {
      current = candidate;
    }
  }
  if (current) result.push(current);
  return result;
}

async function humanizeDraft(draft: string): Promise<string> {
  const parts = splitMarkdown(draft, HUMANIZE_CHUNK_CHARS);
  const rewritten: string[] = [];
  for (const [index, part] of parts.entries()) {
    rewritten.push(await completeChat(`人味改写第 ${index + 1}/${parts.length} 块`, HUMANIZE_SYSTEM, part));
  }
  return rewritten.join("\n\n");
}

async function generateDraft(topicName: string, items: FeedItem[]): Promise<string> {
  const batches = chunks(items, ITEMS_PER_BATCH);
  if (batches.length === 1) {
    return completeChat("生成草稿", SYSTEM_PROMPT, itemsToPrompt(topicName, items));
  }

  const drafts: string[] = [];
  for (const [index, batch] of batches.entries()) {
    console.log(`  … [${topicName}] 生成第 ${index + 1}/${batches.length} 批草稿（${batch.length} 条）`);
    const prompt = `这是第 ${index + 1}/${batches.length} 批原始资讯。\n\n${itemsToPrompt(topicName, batch)}`;
    drafts.push(await completeChat(`第 ${index + 1}/${batches.length} 批草稿`, BATCH_SYSTEM_PROMPT, prompt));
  }

  const merged = drafts
    .map((draft, index) => `## 候选草稿第 ${index + 1}\n\n${draft}`)
    .join("\n\n---\n\n");
  console.log(`  … [${topicName}] 合并 ${drafts.length} 批草稿`);
  return completeChat(
    "合并草稿",
    MERGE_SYSTEM_PROMPT,
    `主题：${topicName}\n以下是分批候选草稿，请合并成一份日报：\n\n${merged}`,
  );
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
    try {
      // ① 生成草稿。大批次先分批，避免高推理模式把正文挤出 completion 预算。
      const draft = await generateDraft(topic.name, items);
      console.log(`  … [${topic.id}] 草稿已生成，调用 DeepSeek 人味改写`);
      const before = scoreAiFlavor(draft);

      // ② 人味改写（第二遍）。若它碰到 token 上限，保留已确认完整的原草稿。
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

      const outPath = resolve(DIGEST_DIR, `${today}-${topic.id}.md`);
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
