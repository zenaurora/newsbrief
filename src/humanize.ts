/**
 * 去 AI 味模块。
 *
 * 提供两件东西，配合 digest.ts 的「生成 → 改写 → 校验」三段式流程：
 *  1. HUMANIZE_SYSTEM —— 第二遍「人味改写」的系统提示。规则主体直接采用社区维护的
 *     anti-slop-writing 规则集全文（vendored，见 vendor/NOTICE.md），前面加一层中文
 *     包装：硬性约束（保事实/链接/结构、不新增不虚构、保留原判断）+ 面向阅读体验的
 *     改写原则（删零信息句、少连接词、抽象转具体、长短句混合、不升华）+ 英文禁用词
 *     表到中文套话的映射。这一层优先级高于后附规则集。
 *  2. scoreAiFlavor() —— 本地确定性检测器，给文本打「AI 味」分（0~100，越高越像人写）。
 *     英文词汇与结构指纹交给 vendored 的 avoid-ai-writing 检测引擎（45 类规则），
 *     中文套话/模板句式/句长节奏由本文件的中文层补充（引擎按空格数词、按 [.!?]
 *     切句，对中文正文会失真，所以这部分自己算）。
 *
 * 设计取向：检测器只对「高置信、跨场景都成立」的信号扣分；引擎按英文语料标定，
 * 对中文正文主要贡献结构信号，因此其得分减半并封顶后再计入，避免误伤。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import AIDetector from "../vendor/ai-detector.cjs";

/** anti-slop-writing 规则集全文（vendored，MIT，见 vendor/NOTICE.md） */
const ANTI_SLOP_RULES = readFileSync(
  resolve(import.meta.dir, "../vendor/anti-slop-system-prompt.md"),
  "utf8",
);

/** 第二遍「人味改写」的系统提示 = 中文包装层 + 社区规则集全文 */
export const HUMANIZE_SYSTEM = `你是一位资深中文编辑。下面是一份「读起来像 AI 写的」中文日报草稿，请依照后附的 anti-slop-writing 规则集改写，让它读起来像真人写的。

硬性约束（优先级高于规则集，冲突时以本节为准）：

【事实与立场——不能改动】
1. 严格保留所有事实、数字、人名、链接和 Markdown 标题/小节结构，一条资讯都不能丢。
2. 绝不新增原文没有的事实、案例、数据、情绪或观点；拿不准的信息宁可不写，不得为了通顺而虚构细节。
3. 保留作者原本的判断和倾向，不要为了显得中立而补上正反两面。
4. 不得把 2~4 句摘要压成一句标题复述。原稿里的背景、旧方案、新方案、关键区别、因果、争议和结果都属于事实信息，改写时必须保留；只删除重复表达。

【删什么】
5. 删掉空泛开场、重复的总结句、没有信息量的过渡句——判据：删掉这句后整段信息量不变，它就该删。
6. 少用「首先 / 其次 / 最后 / 然而 / 此外 / 同时 / 值得注意的是 / 综上所述」这类连接词；句子之间靠内容本身衔接，不要靠连接词硬焊。

【怎么写】
7. 把抽象表达换成具体的对象、动作、数据和结果，但只能用原文已有的信息（见约束 2）。
8. 输出中文。禁用套话（值得注意的是 / 综上所述 / 总的来说 / 在当今…时代 / 赋能 / 助力 / 打造 / 深耕 / 未来可期 / 值得期待 / 让我们拭目以待）和模板句式（不仅仅是…更是… / 这不是一次…而是一次…这类否定对比升格 / 从…到…）；不强行使用比喻、排比、升华或宏大叙事。陈述事实就直接陈述，不要先立一个矮的再推倒它。
9. 长短句混合，不要让每个段落的结构和长度都一样。
10. 每条资讯开头直接进入具体的事，结尾停在实际结论，不做价值升华；整体像一个懂行的人在跟同行讲这件事，而不是媒体稿或宣传稿。语域是不端着的书面语：陈述事实，不对读者喊话（不用「你 / 自己去 / 教你 / 省得你」），也不用「围观 / 捣鼓 / 搞了个」这种过度口语化的词。

【newsbrief 专有约束】
11. 英文术语翻译得地道，不像机翻；括号里可保留关键英文原词。
12. 规则集里提到的 references/*.md 无需加载，禁用词表已内联在规则集正文中。
13. 只输出改写后的 Markdown 正文，不要解释你改了什么，不要用代码块包裹。

---

${ANTI_SLOP_RULES}`;

/** 中文 AI 套话（高置信，出现即扣分） */
const CN_CLICHES = [
  "值得注意的是", "综上所述", "总的来说", "总而言之", "众所周知",
  "数字化时代", "信息爆炸", "日新月异", "生态闭环",
  "赋能", "助力", "打造", "深耕", "布局",
  "未来可期", "值得期待", "让我们拭目以待", "不容小觑",
];

/**
 * 中文模板句式（结构性套路，权重更高）。
 *
 * 只放「正则能可靠判定」的套路。曾经有一条 /从…到…/ 用来拓虚假范围，实测在技术日报
 * 里全是误报——「从 C 迁移到 Rust」「从开发到发布」都是具体事实，却被扣掉 24 分，把总分
 * 压在改写永远跨不过的地板上（LLM 不可能为了凑分去删事实）。上游 avoid-ai-writing 的
 * CATEGORIES.md 早就把 False ranges 归为「LLM judgment only、不给 detector type」，理由
 * 一样：正则分不清具体范围和虚假铺陈。所以这条只保留在 HUMANIZE_SYSTEM 的改写要求里，
 * 不进检测器。
 */
const CN_TEMPLATE_PATTERNS: RegExp[] = [
  /不仅仅?是[^，。；\n]{1,20}(更|而)是/g, // 不仅是…更是…
  // 否定对比升格（「这不是一次普通的功能更新，而是一次彻底的平台重置」），即英文
  // "It's not X, it's Y" 的中文变体。裸的「不是…而是…」是正常人话（「问题不是性能，
  // 而是内存」），所以要求带量词（不是一次…而是…）或贬抑形容词（不是普通的…而是…）
  // 才算命中——这两种铺垫才是 AI 的指纹。
  /不是(?:一[次个场种项]|[^，。；\n]{0,6}(?:普通|简单|单纯|寻常)的)[^，。；\n]{0,22}，\s*(?:而|更)是/g,
  /随着[^，。；\n]{1,20}的(不断)?(发展|推进|深入|普及)/g,
];

export interface AiFlavorReport {
  /** 0~100，越高越像人写；100 = 检测不到明显 AI 味 */
  score: number;
  /** 命中的问题清单（最多列前 8 条），用于展示与讲解 */
  hits: string[];
  metrics: {
    clicheHits: number;
    templateHits: number;
    emDashPer1k: number;
    burstiness: number; // 句长标准差，越大越有节奏
    emoji: number;
    hashtags: number;
    /** vendored 检测引擎原始分，0~100 越高 AI 味越重（方向与本模块 score 相反） */
    engineScore: number;
    /** 引擎标签：Minimal / Some / Strong / Heavy（或 Too short 等） */
    engineLabel: string;
  };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

function countMatches(text: string, patterns: RegExp[]): number {
  let n = 0;
  for (const re of patterns) n += (text.match(re) ?? []).length;
  return n;
}

/**
 * 剥掉 newsbrief 自己模板产生的破折号。
 *
 * SYSTEM_PROMPT 强制要求每条资讯写成 `- **[标题](链接)** — 摘要`，这个分隔符是格式
 * 规定，不是行文风格。不剥的话检测器会把我们自己要求的格式当成「破折号滥用」扣分
 * （实测 36 个破折号里 35 个是它，白扣 12.8 分），而改写永远无法消除。
 * 分隔符要同时认单、双破折号（— / ——）：模型写中文时经常排成双破折号，
 * 实测 v4-pro 就这么干，只认单个会把 62 个分隔符全部漏成「行文风格」。
 */
function stripOwnFormat(text: string): string {
  return text.replace(/^(\s*[-*]\s+\*\*.+?\*\*)\s+—{1,2}\s+/gm, "$1 ");
}

/** 按中英文句末标点切句，返回每句长度，用于估计句长节奏（burstiness） */
function sentenceLengths(text: string): number[] {
  const plain = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 展开 markdown 链接为纯文字
    .replace(/[#*>`_~|-]/g, " "); // 去掉 markdown 标记干扰
  return plain
    .split(/[。！？!?\n]+/)
    .map((s) => s.trim().length)
    .filter((len) => len >= 4);
}

function stddev(nums: number[]): number {
  if (nums.length < 2) return 0;
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const variance = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / nums.length;
  return Math.sqrt(variance);
}

/**
 * 给一段文本打「AI 味」分数。纯本地、无网络、确定性可复现。
 * 分数从 100 出发，按命中的各类信号扣分，最终裁剪到 0~100。
 */
export function scoreAiFlavor(text: string): AiFlavorReport {
  const len = text.length || 1;
  const hits: string[] = [];

  // 1. 中文套话（子串匹配，出现即扣分）
  let clicheHits = 0;
  for (const w of CN_CLICHES) {
    const c = countOccurrences(text, w);
    if (c > 0) { clicheHits += c; hits.push(`套话「${w}」×${c}`); }
  }

  // 2. 中文模板句式（结构性套路，权重更高）
  const templateHits = countMatches(text, CN_TEMPLATE_PATTERNS);
  if (templateHits > 0) hits.push(`模板句式 ×${templateHits}`);

  // 3. vendored 检测引擎：45 类英文词汇 + 结构指纹（em dash、节奏、聊天残留等）。
  //    引擎按英文语料标定，对中文正文只作补充信号：得分减半、封顶 25 再计入。
  const engine = AIDetector.analyzeText(text);
  const engineUsable = !engine.tooShort && !engine.tooLong;
  const enginePenalty = engineUsable ? Math.min(Math.round(engine.score / 2), 25) : 0;
  if (engineUsable) {
    for (const issue of engine.issues.slice(0, 4)) {
      const label = AIDetector.TYPE_LABELS[issue.type] ?? issue.type;
      hits.push(`引擎·${label}「${issue.text.slice(0, 24)}」`);
    }
  }

  // 3b. 破折号密度（每千字，按字符算，对中文比引擎的按词算更稳）。
  //     先剥掉列表分隔符，只统计真正作为行文风格的破折号
  const emDashCount = (stripOwnFormat(text).match(/—/g) ?? []).length;
  const emDashPer1k = (emDashCount / len) * 1000;

  // 4. 句长节奏：太均匀 = AI 味（中英文标点都认，引擎只认 [.!?] 所以这里自己算）
  const lens = sentenceLengths(text);
  const burstiness = Math.round(stddev(lens) * 10) / 10;

  // 5/6. emoji 与话题标签（仅统计，不重罚）
  const emoji = (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;
  const hashtags = (text.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;

  // ---- 扣分 ----
  let penalty = enginePenalty;
  penalty += Math.min(clicheHits * 3, 30);
  penalty += Math.min(templateHits * 8, 32);
  if (emDashPer1k > 2) {
    const p = Math.min((emDashPer1k - 2) * 4, 16);
    penalty += p;
    hits.push(`破折号偏多（${emDashPer1k.toFixed(1)}/千字）`);
  }
  if (lens.length >= 8 && burstiness < 6) {
    penalty += burstiness < 4 ? 12 : 6;
    hits.push(`句长过于均匀（σ=${burstiness}）`);
  }
  if (hashtags > 8) {
    penalty += 5;
    hits.push(`话题标签偏多 ×${hashtags}`);
  }

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  return {
    score,
    hits: hits.slice(0, 8),
    metrics: {
      clicheHits,
      templateHits,
      emDashPer1k: Math.round(emDashPer1k * 10) / 10,
      burstiness,
      emoji,
      hashtags,
      engineScore: engineUsable ? engine.score : 0,
      engineLabel: engine.label,
    },
  };
}
