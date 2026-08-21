/**
 * 从 digests/ 的日报生成小红书发帖文案（复用博客的清洗逻辑，不用 LLM 的小红书草稿）。
 *
 * 小红书长文笔记的约束决定了转换方式：
 *  - 标题 ≤ 20 字 → 单篇用「{话题} Daily · MM-DD」，拆分后用「{话题} 日报 MM-DD（上/下）」
 *  - 不渲染 Markdown、链接不可点 → 速览开头 + 按小节分组的全部条目（纯文本），
 *    结尾给出带链接的博客地址
 *  - 整份文档超过 9000 字或条目超过 40 条 → 按完整条目均衡拆成多篇，不截断摘要
 *
 * 用法：bun run scripts/publish-xhs.ts [--force] [--copy]
 *   默认跳过 xhs/ 里已存在的文案；--force 覆盖重写；--copy 把最新一期的首篇复制进剪贴板。
 */
import { mkdirSync, readdirSync, existsSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { cleanDigest, TOPIC_LABELS } from "./publish-blog";

const ROOT = resolve(import.meta.dir, "..");
const DIGEST_DIR = join(ROOT, "digests");
const XHS_DIR = process.env.XHS_DIR ?? join(ROOT, "xhs");
const FORCE = process.argv.includes("--force");
const COPY = process.argv.includes("--copy");

const BLOG_URL = "zenaurora.github.io/daily";

/** 给小红书平台限制留出余量；按最终 txt（标题、正文和换行）计算。 */
export const XHS_MAX_DOCUMENT_CHARS = 9000;
/** 即使摘要很短，单篇也不堆超过这个数量的资讯。 */
export const XHS_MAX_ITEMS_PER_NOTE = 40;

/** 话题 → 结尾话题标签 */
const TOPIC_TAGS: Record<string, string> = {
  rust: "#Rust #编程 #开源 #技术日报",
  racing: "#赛车 #F1 #SimRacing #模拟赛车",
};

interface DigestItem {
  section: string;
  title: string;
  desc: string;
}

export interface XhsNote {
  title: string;
  note: string;
  part: number;
  totalParts: number;
}

export interface BuildNotesOptions {
  maxDocumentChars?: number;
  maxItemsPerNote?: number;
}

/** 把清洗后的博客正文解析成：速览段 + 条目列表 */
function parseBody(body: string): { overview: string; items: DigestItem[] } {
  const lines = body.split("\n");
  let overview = "";
  let section = "";
  const items: DigestItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    if (/^##\s*今日速览/.test(trimmed)) {
      // 速览 = 标题后的第一段
      const para: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        if (t === "" && para.length > 0) break;
        if (t === "" || t === "---" || t.startsWith("#")) {
          if (para.length > 0) break;
          continue;
        }
        para.push(t);
      }
      overview = para.join("");
      continue;
    }

    const sec = trimmed.match(/^#{2,3}\s+(.+)$/);
    if (sec) {
      section = sec[1].trim();
      continue;
    }

    // 条目行：- **[标题](链接)**，描述可能跟在同一行（「** — 描述」）或后续缩进行里
    const item = trimmed.match(/^-\s+\*\*\[(.+?)\]\(.+?\)\*\*\s*(?:[—–:：]\s*)?(.*)$/);
    if (item) {
      const desc: string[] = item[2] ? [item[2].trim()] : [];
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        if (t === "" || /^[-#]/.test(t)) break;
        desc.push(t);
      }
      items.push({ section, title: item[1].trim(), desc: desc.join("") });
    }
  }
  return { overview, items };
}

/** 去掉 Markdown 语法痕迹，转成纯文本 */
function plainText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .trim();
}

function positiveLimit(value: number | undefined, fallback: number, label: string): number {
  const limit = value ?? fallback;
  if (!Number.isFinite(limit) || limit <= 0) throw new Error(`${label} 必须是正数`);
  return Math.floor(limit);
}

/** 按 Unicode 字符而不是 UTF-16 code unit 计数，emoji 不会被算成两个字。 */
export function countCharacters(text: string): number {
  return Array.from(text).length;
}

export function noteDocument(note: Pick<XhsNote, "title" | "note">): string {
  return `${note.title}\n\n${note.note}\n`;
}

function renderItems(items: DigestItem[]): string {
  const parts: string[] = [];
  let lastSection = "";
  for (const it of items) {
    const desc = plainText(it.desc);
    const sectionLine = it.section && it.section !== lastSection ? `【${it.section}】\n` : "";
    parts.push(`${sectionLine}▸ ${it.title}\n${desc}`);
    lastSection = it.section || lastSection;
  }
  return parts.join("\n\n");
}

function splitTitle(label: string, date: string, part: number, totalParts: number): string {
  const suffix = totalParts === 2 ? (part === 1 ? "上" : "下") : `${part}/${totalParts}`;
  return `${label} 日报 ${date.slice(5)}（${suffix}）`;
}

function renderNote(
  date: string,
  label: string,
  overview: string,
  tags: string,
  items: DigestItem[],
  part: number,
  totalParts: number,
): XhsNote {
  const title = totalParts === 1
    ? `${label} Daily · ${date.slice(5)}`
    : splitTitle(label, date, part, totalParts);
  // 分篇关系由标题中的「上 / 下」或「N/M」表达，正文不加入额外提示语。
  const intro = part === 1 ? overview : "";
  const footer = `\n\n完整版（带链接）在博客：${BLOG_URL}\n\n${tags}`;
  const content = [intro, renderItems(items)].filter(Boolean).join("\n\n");
  return { title, note: `${content}${footer}`, part, totalParts };
}

interface PartitionResult {
  groups: DigestItem[][];
  cost: number;
}

/**
 * 在固定篇数下寻找连续、完整且尽量等长的条目分组。平方和成本会倾向于均衡，
 * 同时每个候选分组都按最终标题、导语、页脚精确校验 9000 字限制。
 */
function partitionItems(
  date: string,
  label: string,
  overview: string,
  tags: string,
  items: DigestItem[],
  totalParts: number,
  maxDocumentChars: number,
  maxItemsPerNote: number,
): DigestItem[][] | null {
  const memo = new Map<string, PartitionResult | null>();

  function visit(partIndex: number, start: number): PartitionResult | null {
    const key = `${partIndex}:${start}`;
    if (memo.has(key)) return memo.get(key)!;

    const remainingParts = totalParts - partIndex;
    if (remainingParts === 0) return start === items.length ? { groups: [], cost: 0 } : null;

    const remainingItems = items.length - start;
    if (remainingItems < remainingParts || remainingItems > remainingParts * maxItemsPerNote) {
      memo.set(key, null);
      return null;
    }

    let best: PartitionResult | null = null;
    const maxEnd = Math.min(
      items.length - (remainingParts - 1),
      start + maxItemsPerNote,
    );
    for (let end = start + 1; end <= maxEnd; end++) {
      const group = items.slice(start, end);
      const rendered = renderNote(
        date,
        label,
        overview,
        tags,
        group,
        partIndex + 1,
        totalParts,
      );
      const length = countCharacters(noteDocument(rendered));
      if (length > maxDocumentChars) continue;

      const tail = visit(partIndex + 1, end);
      if (!tail) continue;
      const candidate = { groups: [group, ...tail.groups], cost: length ** 2 + tail.cost };
      if (!best || candidate.cost < best.cost) best = candidate;
    }

    memo.set(key, best);
    return best;
  }

  return visit(0, 0)?.groups ?? null;
}

/**
 * 从一份完整日报构建一篇或多篇 XHS 文案。拆分是发布层的确定性排版，不再调用 LLM；
 * 因而完整 Markdown 日报仍是唯一事实源，所有资讯都会原样进入且只进入一个分篇。
 */
export function buildNotes(
  date: string,
  topic: string,
  body: string,
  options: BuildNotesOptions = {},
): XhsNote[] {
  const label = TOPIC_LABELS[topic] ?? topic;
  const { overview, items } = parseBody(body);
  const tags = TOPIC_TAGS[topic] ?? "#技术日报";
  const maxDocumentChars = positiveLimit(
    options.maxDocumentChars,
    XHS_MAX_DOCUMENT_CHARS,
    "maxDocumentChars",
  );
  const maxItemsPerNote = positiveLimit(
    options.maxItemsPerNote,
    XHS_MAX_ITEMS_PER_NOTE,
    "maxItemsPerNote",
  );
  const single = renderNote(date, label, overview, tags, items, 1, 1);
  if (
    items.length <= maxItemsPerNote &&
    countCharacters(noteDocument(single)) <= maxDocumentChars
  ) {
    return [single];
  }

  if (items.length < 2) {
    throw new Error("单条资讯已超过 XHS 文档字数上限，无法在不截断摘要的前提下拆分");
  }

  const minimumParts = Math.max(
    2,
    Math.ceil(items.length / maxItemsPerNote),
    Math.ceil(countCharacters(noteDocument(single)) / maxDocumentChars),
  );
  for (let totalParts = minimumParts; totalParts <= items.length; totalParts++) {
    const groups = partitionItems(
      date,
      label,
      overview,
      tags,
      items,
      totalParts,
      maxDocumentChars,
      maxItemsPerNote,
    );
    if (groups) {
      return groups.map((group, index) =>
        renderNote(date, label, overview, tags, group, index + 1, totalParts));
    }
  }

  throw new Error("存在无法装入单篇 XHS 文档的资讯条目；已拒绝截断，请缩短该条摘要后重试");
}

function configuredLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return positiveLimit(parsed, fallback, name);
}

function outputPathForPart(file: string, part: number): string {
  const suffix = part === 1 ? ".txt" : `-part${part}.txt`;
  return join(XHS_DIR, file.replace(/\.md$/, suffix));
}

async function main() {
  mkdirSync(XHS_DIR, { recursive: true });

  const files = readdirSync(DIGEST_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}-[\w-]+\.md$/.test(f))
    .sort();
  if (files.length === 0) {
    console.log("digests/ 里没有日报文件，先跑 bun run digest");
    return;
  }

  let lastOut: string | null = null;
  let generated = 0;
  let skipped = 0;
  for (const file of files) {
    const m = file.match(/^(\d{4}-\d{2}-\d{2})-([\w-]+)\.md$/)!;
    const [, date, topic] = m;
    const raw = await Bun.file(join(DIGEST_DIR, file)).text();
    const parsed = cleanDigest(raw, date, topic);
    if (!parsed.body) {
      console.warn(`  ! ${file} 清洗后内容为空，跳过`);
      continue;
    }
    const notes = buildNotes(date, topic, parsed.body, {
      maxDocumentChars: configuredLimit("NEWSBRIEF_XHS_MAX_CHARS", XHS_MAX_DOCUMENT_CHARS),
      maxItemsPerNote: configuredLimit("NEWSBRIEF_XHS_MAX_ITEMS", XHS_MAX_ITEMS_PER_NOTE),
    });
    const outPaths = notes.map((note) => outputPathForPart(file, note.part));
    const existing = outPaths.filter(existsSync);
    if (!FORCE && existing.length === outPaths.length) {
      skipped += notes.length;
      lastOut = outPaths[0];
      continue;
    }
    // 历史版本只会生成原文件名这一篇；新规则虽会将其判定为多篇，普通运行仍应
    // 安静保留旧文案。只有显式 --force 时才迁移为上、下篇。
    if (!FORCE && existing.length === 1 && existing[0] === outPaths[0]) {
      skipped++;
      lastOut = outPaths[0];
      continue;
    }
    if (!FORCE && existing.length > 0) {
      console.warn(`  ! ${file} 的分篇文件不完整，跳过以免覆盖；使用 --force 重新生成`);
      skipped += notes.length;
      continue;
    }

    for (const [index, note] of notes.entries()) {
      const outPath = outPaths[index];
      const document = noteDocument(note);
      await Bun.write(outPath, document);
      generated++;
      console.log(
        `  ✓ ${file}${notes.length > 1 ? ` 第 ${note.part}/${note.totalParts} 篇` : ""}` +
          ` → ${outPath}（整份 ${countCharacters(document)} 字）`,
      );
    }
    lastOut = outPaths[0];

    // --force 可能把旧的三篇改成两篇，清理不再属于当前结果的可再生分篇文件。
    if (FORCE) {
      const stem = file.replace(/\.md$/, "");
      const expected = new Set(outPaths);
      for (const candidate of readdirSync(XHS_DIR)) {
        if (!new RegExp(`^${stem}-part\\d+\\.txt$`).test(candidate)) continue;
        const candidatePath = join(XHS_DIR, candidate);
        if (!expected.has(candidatePath)) unlinkSync(candidatePath);
      }
    }
  }
  console.log(`文案生成完成：新增 ${generated} 篇，跳过已存在 ${skipped} 篇`);

  if (COPY && lastOut) {
    const proc = Bun.spawn(["pbcopy"], { stdin: "pipe" });
    proc.stdin.write(await Bun.file(lastOut).text());
    proc.stdin.end();
    await proc.exited;
    console.log(`已复制到剪贴板：${lastOut}`);
  }
}

if (import.meta.main) main();
