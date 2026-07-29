import Parser from "rss-parser";
import { createHash } from "node:crypto";
import { sources } from "./config";
import { saveItems } from "./store";
import type { FeedItem, SourceConfig } from "./types";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
export { USER_AGENT, decodeEntities };
const SUMMARY_MAX = 500;
/** 同一域名下两次请求的间隔，避免限流；Reddit 对匿名拉取尤其严格，间隔要更长 */
const PER_HOST_DELAY_MS = 2_000;
const HOST_DELAY_OVERRIDES: Record<string, number> = {
  "www.reddit.com": 10_000,
};

const parser = new Parser();

async function fetchFeedText(url: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return res.text();
    // 限流时等一段时间重试一次；其余错误直接抛出，漏掉的条目下次采集会补回
    if (res.status === 429 && attempt === 0) {
      await Bun.sleep(30_000);
      continue;
    }
    throw new Error(`HTTP ${res.status}`);
  }
}

function hashId(link: string): string {
  return createHash("sha256").update(link).digest("hex").slice(0, 16);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
};

/** 解码常见 HTML 实体，未知实体退化为空格，避免 AT&amp;T 这类文本被破坏 */
function decodeEntities(text: string): string {
  const fromCodePoint = (cp: number) =>
    cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (_, name) => NAMED_ENTITIES[name.toLowerCase()] ?? " ");
}

/** 去掉 HTML 标签，解码实体，压缩空白，截断到摘要长度 */
function toPlainSummary(html: string | undefined): string {
  if (!html) return "";
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SUMMARY_MAX);
}

function toIso(dateStr: string | undefined): string {
  const d = dateStr ? new Date(dateStr) : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/**
 * Reddit 链接帖的 RSS 摘要只有 submitted by 占位符，真正的内容在 [link] 指向的外链里。
 * 把外链 URL 从 content HTML 里抠出来存下，供补料阶段抓正文；
 * 自帖的 [link] 指回帖子本身，没有补料价值，过滤掉。
 */
function extractExtLink(html: string | undefined, selfLink: string): string {
  const m = html?.match(/<a href="([^"]+)">\s*\[link\]\s*<\/a>/);
  if (!m) return "";
  const url = decodeEntities(m[1]).trim();
  return url && url !== selfLink ? url : "";
}

async function fetchRss(topic: string, source: SourceConfig): Promise<FeedItem[]> {
  const xml = await fetchFeedText(source.url!);
  const feed = await parser.parseString(xml);
  return (feed.items ?? [])
    .filter((it) => it.link && it.title)
    .map((it) => ({
      id: hashId(it.link!),
      topic,
      sourceId: source.id,
      sourceName: source.name,
      title: it.title!.trim(),
      link: it.link!,
      publishedAt: toIso(it.isoDate ?? it.pubDate),
      summary: toPlainSummary(it.contentSnippet ?? it.content ?? it.summary),
      extLink: extractExtLink(it.content, it.link!),
    }));
}

/** 拉取仓库最新 open PR，用于「新 RFC 提案」这类以 PR 形式出现的内容 */
async function fetchGithubPulls(topic: string, source: SourceConfig): Promise<FeedItem[]> {
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/vnd.github+json",
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  const url = `https://api.github.com/repos/${source.repo}/pulls?state=open&sort=created&direction=desc&per_page=30`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const pulls = (await res.json()) as Array<{
    html_url: string;
    title: string;
    created_at: string;
    body: string | null;
  }>;
  return pulls.map((pr) => ({
    id: hashId(pr.html_url),
    topic,
    sourceId: source.id,
    sourceName: source.name,
    title: pr.title.trim(),
    link: pr.html_url,
    publishedAt: toIso(pr.created_at),
    summary: toPlainSummary(pr.body ?? ""),
  }));
}

async function fetchOne(topicId: string, source: SourceConfig): Promise<void> {
  try {
    const items =
      source.type === "github-pulls"
        ? await fetchGithubPulls(topicId, source)
        : await fetchRss(topicId, source);
    const added = saveItems(items);
    console.log(`  ✓ [${topicId}] ${source.name}: ${items.length} 条，新增 ${added}`);
  } catch (err) {
    console.warn(`  ✗ [${topicId}] ${source.name}: ${(err as Error).message}`);
  }
}

function hostOf(source: SourceConfig): string {
  if (source.type === "github-pulls") return "api.github.com";
  return new URL(source.url!).hostname;
}

/** 全量采集：不同域名并发、同域名串行加间隔，单源失败不影响整体 */
export async function fetchAll(): Promise<void> {
  const byHost = new Map<string, Array<{ topicId: string; source: SourceConfig }>>();
  for (const topic of sources.topics) {
    for (const source of topic.sources) {
      const host = hostOf(source);
      if (!byHost.has(host)) byHost.set(host, []);
      byHost.get(host)!.push({ topicId: topic.id, source });
    }
  }
  await Promise.all(
    [...byHost.entries()].map(async ([host, group]) => {
      const delay = HOST_DELAY_OVERRIDES[host] ?? PER_HOST_DELAY_MS;
      for (let i = 0; i < group.length; i++) {
        if (i > 0) await Bun.sleep(delay);
        await fetchOne(group[i].topicId, group[i].source);
      }
    }),
  );
}
