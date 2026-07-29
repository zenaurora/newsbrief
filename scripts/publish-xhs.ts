/**
 * 从 digests/ 的日报生成小红书发帖文案（复用博客的清洗逻辑，不用 LLM 的小红书草稿）。
 *
 * 小红书长文笔记的约束决定了转换方式：
 *  - 标题 ≤ 20 字 → 固定用「{话题} Daily · MM-DD」
 *  - 不渲染 Markdown、链接不可点 → 速览开头 + 按小节分组的条目全文（纯文本），
 *    超出长文字数上限时按条目折叠，结尾引导去博客看带链接的版本
 *
 * 用法：bun run scripts/publish-xhs.ts [--force] [--copy]
 *   默认跳过 xhs/ 里已存在的文案；--force 覆盖重写；--copy 把最新一篇复制进剪贴板。
 */
import { mkdirSync, readdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { cleanDigest, TOPIC_LABELS } from "./publish-blog";

const ROOT = resolve(import.meta.dir, "..");
const DIGEST_DIR = join(ROOT, "digests");
const XHS_DIR = process.env.XHS_DIR ?? join(ROOT, "xhs");
const FORCE = process.argv.includes("--force");
const COPY = process.argv.includes("--copy");

/** 正文字数预算（长文笔记，留余量给平台计数差异） */
const BODY_BUDGET = 4800;

const BLOG_URL = "zenaurora.github.io/daily";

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

    const sec = trimmed.match(/^###\s+(.+)$/);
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

/** 按句子边界把段落收到预算内，保证输出的都是完整句 */
function fitSentences(text: string, max: number): string {
  if (text.length <= max) return text;
  const sentences = text.split(/(?<=[。！？])/);
  let out = "";
  for (const s of sentences) {
    if (out.length + s.length > max) break;
    out += s;
  }
  return out || sentences[0];
}

function buildNote(date: string, topic: string, body: string) {
  const label = TOPIC_LABELS[topic] ?? topic;
  const title = `${label} Daily · ${date.slice(5)}`;
  const { overview, items } = parseBody(body);
  const tags = TOPIC_TAGS[topic] ?? "#技术日报";
  const footer = `\n完整版（带链接）在博客：${BLOG_URL}\n\n${tags}`;

  // 开头：速览段直接用，超预算一半就按句子边界收
  const head = fitSentences(overview, Math.floor(BODY_BUDGET / 2));

  // 逐条塞条目（全文），按小节分组，塞不下就停
  const parts: string[] = [head, ""];
  let used = head.length + footer.length + 30; // 30 = 小节标题和折叠行余量
  let shown = 0;
  let lastSection = "";
  for (const it of items) {
    const desc = fitSentences(plainText(it.desc), 400);
    const sectionLine = it.section && it.section !== lastSection ? `【${it.section}】\n` : "";
    const line = `${sectionLine}▸ ${it.title}\n${desc}`;
    if (used + line.length + 2 > BODY_BUDGET) break;
    parts.push(line, "");
    used += line.length + 2; // +2：每条后面还跟一个空行
    lastSection = it.section || lastSection;
    shown++;
  }
  if (shown < items.length) {
    parts.push(`剩下 ${items.length - shown} 条不展开了，都在博客完整版里。`);
  }

  const note = `${parts.join("\n").trim()}\n${footer}`;
  return { title, note };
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
    const outPath = join(XHS_DIR, file.replace(/\.md$/, ".txt"));
    if (!FORCE && existsSync(outPath)) {
      skipped++;
      lastOut = outPath;
      continue;
    }

    const raw = await Bun.file(join(DIGEST_DIR, file)).text();
    const parsed = cleanDigest(raw, date, topic);
    if (!parsed.body) {
      console.warn(`  ! ${file} 清洗后内容为空，跳过`);
      continue;
    }
    const { title, note } = buildNote(date, topic, parsed.body);
    await Bun.write(outPath, `${title}\n\n${note}\n`);
    generated++;
    lastOut = outPath;
    console.log(`  ✓ ${file} → ${outPath}（标题 ${title.length} 字 / 正文 ${note.length} 字）`);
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
