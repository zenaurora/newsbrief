import { USER_AGENT, decodeEntities } from "./fetcher";
import { enrichTargets, saveEnrichment } from "./store";

/**
 * 原文补料：在生成日报前尽量抓取每条资讯的源页面正文，去掉网页壳后存回库里。
 * Reddit 链接帖优先抓其外链；抓不到时由 store 退回 feed/API 自带摘要。
 * 结果按 id 缓存，每条链接只抓一次。
 */

/** 与日报窗口一致：只给可能进今天日报的条目补料，历史条目不浪费请求 */
const SINCE_HOURS = 36;
/** 单篇文章正文上限；digest 还会按当日总输入预算做第二层裁剪 */
const ENRICHED_MAX = 6000;
/** 图片 / 视频 / 二进制文件抓不出可读正文，直接跳过 */
const SKIP_URL = /\.(png|jpe?g|gif|webp|svg|mp4|webm|pdf|zip)(\?|$)/i;
const SKIP_HOSTS = new Set([
  "i.redd.it", "v.redd.it", // Reddit 媒体直链
  "www.youtube.com", "youtu.be", // 视频页抓不到字幕，正文全是站点模板
  "x.com", "twitter.com", // 需要登录，抓回来只有壳
  "www.reuters.com", "reuters.com", // 匿名正文请求稳定返回 401，保留 feed 摘要即可
]);
/** 同域名串行间隔。补料的目标域很分散，1 秒足够礼貌 */
const PER_HOST_DELAY_MS = 1_000;

/**
 * 从整页 HTML 提取正文：优先 <article>/<main> 缩小范围（避开导航页脚），
 * 去掉脚本样式，剥标签、解实体、压空白，截断到补料上限。
 */
export function htmlToText(html: string): string {
  const scoped =
    html.match(/<article[\s\S]*?<\/article>/i)?.[0] ??
    html.match(/<main[\s\S]*?<\/main>/i)?.[0] ??
    html;
  return decodeEntities(
    scoped
      .replace(/<(script|style|nav|header|footer|aside|form|svg)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/?(?:p|div|section|h[1-6]|li|blockquote|pre|br)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim()
    .slice(0, ENRICHED_MAX);
}

async function fetchPageText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!/html|xml|text/.test(type)) return "";
  return htmlToText(await res.text());
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** 全量补料：不同域名并发、同域名串行加间隔，单条失败不影响整体 */
export async function enrichAll(): Promise<void> {
  const targets = enrichTargets(SINCE_HOURS);
  if (targets.length === 0) {
    console.log("  - 没有需要补料的条目");
    return;
  }

  // 目标页面：优先 Reddit 帖抠出来的外链，没有外链的用条目自身链接。
  // 抓不出正文的类型（媒体直链、Reddit 评论页——匿名抓 HTML 会被挡）当场标记跳过。
  const byHost = new Map<string, Array<{ id: string; url: string }>>();
  let skipped = 0;
  for (const t of targets) {
    const url = t.extLink || t.link;
    const host = hostOf(url);
    // GitHub PR 的 API body 已经是作者原文；网页壳比它噪声更大，直接保留 feed/API 材料。
    const apiBodyIsBetter = /github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(url) && t.summary.length >= 100;
    if (
      !host ||
      SKIP_HOSTS.has(host) ||
      host.endsWith("reddit.com") ||
      SKIP_URL.test(url) ||
      apiBodyIsBetter
    ) {
      saveEnrichment(t.id, "");
      skipped++;
      continue;
    }
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host)!.push({ id: t.id, url });
  }

  let ok = 0;
  let failed = 0;
  await Promise.all(
    [...byHost.values()].map(async (group) => {
      for (let i = 0; i < group.length; i++) {
        if (i > 0) await Bun.sleep(PER_HOST_DELAY_MS);
        const job = group[i];
        try {
          const text = await fetchPageText(job.url);
          saveEnrichment(job.id, text);
          if (text) ok++;
          else failed++;
        } catch (err) {
          saveEnrichment(job.id, "");
          failed++;
          console.warn(`  ✗ 补料失败 ${job.url}: ${(err as Error).message}`);
        }
      }
    }),
  );
  console.log(`  ✓ 补料完成：成功 ${ok}，失败 ${failed}，跳过 ${skipped}（共 ${targets.length} 条候选）`);
}
