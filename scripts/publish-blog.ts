/**
 * 把 digests/ 下的日报清洗后发布到 astro-erudite 博客的 daily 内容集合。
 *
 * 清洗规则：
 *  - 去掉文件头的 H1 标题和「由 newsbrief 自动生成」引用行（信息进 frontmatter）
 *  - 去掉正文里 LLM 重复输出的标题行（如「# 赛车日报 | 2026-07-29」「今日 Rust 日报」）
 *  - 把「**今日速览**」伪标题统一成「## 今日速览」，并提取首段作为 description
 *  - 整段删除【小红书草稿】小节
 *  - 去掉结尾的去 AI 味评分行和悬空分隔线
 *
 * 用法：bun run scripts/publish-blog.ts [--force]
 *   默认跳过博客里已存在的日报；--force 覆盖重写。
 */
import { mkdirSync, readdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DIGEST_DIR = join(ROOT, "digests");
const BLOG_DAILY_DIR =
  process.env.BLOG_DAILY_DIR ??
  resolve(ROOT, "../astro-erudite/src/content/daily");
const FORCE = process.argv.includes("--force");

/** 话题 id → 博客里展示用的短名 */
export const TOPIC_LABELS: Record<string, string> = {
  rust: "Rust",
  racing: "赛车",
};

export interface ParsedDigest {
  date: string;
  topic: string;
  title: string;
  description: string;
  sourceCount: number | null;
  body: string;
}

export function cleanDigest(raw: string, date: string, topic: string): ParsedDigest {
  const lines = raw.split("\n");
  let sourceCount: number | null = null;
  let topicName = TOPIC_LABELS[topic] ?? topic;

  // 头部：H1 + 引用行
  const h1 = lines[0]?.match(/^#\s+(.+?)\s*日报\s*·/);
  if (h1) topicName = TOPIC_LABELS[topic] ?? h1[1].trim();

  const kept: string[] = [];
  let inXhs = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 生成信息引用行：提取筛选条数后丢弃
    const gen = trimmed.match(/^>\s*由 newsbrief 自动生成.*?(\d+)\s*条/);
    if (gen) {
      sourceCount = Number(gen[1]);
      continue;
    }

    // 【小红书草稿】小节：从标题行删到下一条分隔线（或文件尾）
    if (!inXhs && /^(#{1,6}\s*)?(\*\*)?【小红书草稿】/.test(trimmed)) {
      inXhs = true;
      // 若紧邻上方是分隔线，把它也一并去掉
      while (kept.length > 0 && ["---", ""].includes(kept[kept.length - 1].trim())) {
        kept.pop();
      }
      continue;
    }
    if (inXhs) {
      if (trimmed === "---") inXhs = false;
      continue;
    }

    // 重复标题：任何「xx日报」样式的 H1 / 独行短句
    if (/^#\s/.test(trimmed) && /日报/.test(trimmed)) continue;
    if (/^今日.{0,12}日报$/.test(trimmed)) continue;

    // 结尾评分行
    if (/^\*去 AI 味评分/.test(trimmed)) continue;

    // 「**今日速览**」伪标题 → 标准 H2
    if (/^\*\*今日速览\*\*\s*$/.test(trimmed)) {
      kept.push("## 今日速览");
      continue;
    }

    kept.push(line);
  }

  // 收尾：去掉悬空的分隔线和空行
  while (kept.length > 0 && ["---", ""].includes(kept[kept.length - 1].trim())) {
    kept.pop();
  }
  // 开头空行
  while (kept.length > 0 && kept[0].trim() === "") kept.shift();

  const body = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  // description：速览段的第一段，截断到 ~120 字
  let description = "";
  const overviewMatch = body.match(/##\s*今日速览\s*\n+([^\n#][^\n]*)/);
  const firstPara =
    overviewMatch?.[1] ??
    body.split("\n").find((l) => l.trim() && !l.startsWith("#")) ??
    "";
  description = firstPara.replace(/\*\*/g, "").replace(/\s+$/g, "").trim();
  if (description.length > 120) description = `${description.slice(0, 119)}…`;

  return {
    date,
    topic,
    title: `${topicName} 日报 · ${date}`,
    description,
    sourceCount,
    body,
  };
}

function toFrontmatter(d: ParsedDigest): string {
  const esc = (s: string) => s.replace(/"/g, '\\"');
  const fm = [
    "---",
    `title: "${esc(d.title)}"`,
    `description: "${esc(d.description)}"`,
    `date: ${d.date}`,
    `topic: ${d.topic}`,
    ...(d.sourceCount != null ? [`sourceCount: ${d.sourceCount}`] : []),
    "---",
    "",
  ];
  return fm.join("\n");
}

async function main() {
  mkdirSync(BLOG_DAILY_DIR, { recursive: true });

  const files = readdirSync(DIGEST_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}-[\w-]+\.md$/.test(f))
    .sort();
  if (files.length === 0) {
    console.log("digests/ 里没有日报文件，先跑 bun run digest");
    return;
  }

  let published = 0;
  let skipped = 0;
  for (const file of files) {
    const m = file.match(/^(\d{4}-\d{2}-\d{2})-([\w-]+)\.md$/)!;
    const [, date, topic] = m;
    const outPath = join(BLOG_DAILY_DIR, file);
    if (!FORCE && existsSync(outPath)) {
      skipped++;
      continue;
    }

    const raw = await Bun.file(join(DIGEST_DIR, file)).text();
    const parsed = cleanDigest(raw, date, topic);
    if (!parsed.body) {
      console.warn(`  ! ${file} 清洗后内容为空，跳过`);
      continue;
    }
    await Bun.write(outPath, toFrontmatter(parsed) + parsed.body + "\n");
    published++;
    console.log(`  ✓ ${file} → ${outPath}`);
  }
  console.log(`发布完成：新增 ${published} 篇，跳过已存在 ${skipped} 篇`);
}

if (import.meta.main) main();
