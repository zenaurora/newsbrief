import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { DATA_DIR, DB_PATH } from "./config";
import type { FeedItem } from "./types";

mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(DB_PATH);

/** id 是 link 的 hash，同一条 link 可能出现在多个 topic，所以主键是 (id, topic) */
const ITEMS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS items (
    id           TEXT NOT NULL,
    topic        TEXT NOT NULL,
    source_id    TEXT NOT NULL,
    source_name  TEXT NOT NULL,
    title        TEXT NOT NULL,
    link         TEXT NOT NULL,
    published_at TEXT NOT NULL,
    summary      TEXT NOT NULL DEFAULT '',
    ext_link     TEXT NOT NULL DEFAULT '',
    enriched_summary TEXT NOT NULL DEFAULT '',
    enriched_at  TEXT,
    fetched_at   TEXT NOT NULL,
    digested_at  TEXT,
    PRIMARY KEY (id, topic)
  );
`;
db.exec(ITEMS_SCHEMA);

// 旧库的主键是 id 全局唯一，迁移为 (id, topic) 复合主键
{
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'`)
    .get() as { sql: string } | null;
  if (row && !row.sql.includes("PRIMARY KEY (id, topic)")) {
    db.exec(`
      BEGIN;
      DROP INDEX IF EXISTS idx_items_topic_digested;
      ALTER TABLE items RENAME TO items_old;
      ${ITEMS_SCHEMA}
      INSERT OR IGNORE INTO items
        (id, topic, source_id, source_name, title, link, published_at, summary, fetched_at, digested_at)
      SELECT id, topic, source_id, source_name, title, link, published_at, summary, fetched_at, digested_at
      FROM items_old;
      DROP TABLE items_old;
      COMMIT;
    `);
  }
}

db.exec(`CREATE INDEX IF NOT EXISTS idx_items_topic_digested ON items (topic, digested_at);`);

// 增量迁移：老库补上外链与补料三列，新库建表时已包含
{
  const cols = db.prepare(`PRAGMA table_info(items)`).all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("ext_link"))
    db.exec(`ALTER TABLE items ADD COLUMN ext_link TEXT NOT NULL DEFAULT ''`);
  if (!names.has("enriched_summary"))
    db.exec(`ALTER TABLE items ADD COLUMN enriched_summary TEXT NOT NULL DEFAULT ''`);
  if (!names.has("enriched_at"))
    db.exec(`ALTER TABLE items ADD COLUMN enriched_at TEXT`);
}

const insertStmt = db.prepare(`
  INSERT OR IGNORE INTO items
    (id, topic, source_id, source_name, title, link, published_at, summary, ext_link, fetched_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

/** 批量入库，返回真正新增的条数（重复的被 IGNORE 掉） */
export function saveItems(items: FeedItem[]): number {
  const now = new Date().toISOString();
  let added = 0;
  const tx = db.transaction((batch: FeedItem[]) => {
    for (const it of batch) {
      const res = insertStmt.run(
        it.id, it.topic, it.sourceId, it.sourceName,
        it.title, it.link, it.publishedAt, it.summary, it.extLink ?? "", now,
      );
      added += res.changes;
    }
  });
  tx(items);
  return added;
}

/** 发布时间上限：超过 7 天的老帖即使刚抓到也不进日报，防止新增信源时灌入历史 */
const PUBLISHED_MAX_AGE_MS = 7 * 24 * 3600_000;

/**
 * 取某个主题下未进过日报、且在 sinceHours 内新抓到的条目。
 * 窗口按 fetched_at 算：即使漏跑几天或 feed 延迟收录，只要是新抓到的就不会丢。
 */
export function pendingItems(topic: string, sinceHours: number, limit: number): FeedItem[] {
  const fetchedSince = new Date(Date.now() - sinceHours * 3600_000).toISOString();
  const publishedSince = new Date(Date.now() - PUBLISHED_MAX_AGE_MS).toISOString();
  const rows = db
    .prepare(`
      SELECT id, topic, source_id, source_name, title, link, published_at,
             -- 补过料的用抓回来的正文节选，没补过或补料失败的退回 feed 自带摘要
             CASE WHEN enriched_summary != '' THEN enriched_summary ELSE summary END AS summary,
             CASE WHEN enriched_summary != '' THEN 'article' ELSE 'feed' END AS content_kind
      FROM items
      WHERE topic = ? AND digested_at IS NULL AND fetched_at >= ? AND published_at >= ?
      ORDER BY published_at DESC
      LIMIT ?
    `)
    .all(topic, fetchedSince, publishedSince, limit) as Record<string, string>[];
  return rows.map((r) => ({
    id: r.id,
    topic: r.topic,
    sourceId: r.source_id,
    sourceName: r.source_name,
    title: r.title,
    link: r.link,
    publishedAt: r.published_at,
    summary: r.summary,
    contentKind: r.content_kind as FeedItem["contentKind"],
  }));
}

export function markDigested(items: Pick<FeedItem, "id" | "topic">[]): void {
  if (items.length === 0) return;
  const now = new Date().toISOString();
  // 主键是 (id, topic)，只标记当前 topic 的行，不影响其他 topic 的同 link 条目
  const stmt = db.prepare(`UPDATE items SET digested_at = ? WHERE id = ? AND topic = ?`);
  const tx = db.transaction((batch: Pick<FeedItem, "id" | "topic">[]) => {
    for (const it of batch) stmt.run(now, it.id, it.topic);
  });
  tx(items);
}

/** 补料候选：只带定位目标页面所需的字段 */
export interface EnrichTarget {
  id: string;
  link: string;
  extLink: string;
  summary: string;
}

/**
 * 取需要补料的条目：只要还可能进入日报，就尽量抓原始文章正文，不再仅补
 * “摘要过短”的条目。按 id 聚合：同一条 link 在多个 topic 里只抓一次。
 */
export function selectEnrichTargets(
  database: Database,
  sinceHours: number,
  now = Date.now(),
): EnrichTarget[] {
  const fetchedSince = new Date(now - sinceHours * 3600_000).toISOString();
  const publishedSince = new Date(now - PUBLISHED_MAX_AGE_MS).toISOString();
  const rows = database
    .prepare(`
      SELECT id, MAX(link) AS link, MAX(ext_link) AS ext_link, MAX(summary) AS summary
      FROM items
      WHERE enriched_at IS NULL AND digested_at IS NULL
        AND fetched_at >= ? AND published_at >= ?
      GROUP BY id
    `)
    .all(fetchedSince, publishedSince) as Record<string, string>[];
  return rows.map((r) => ({
    id: r.id,
    link: r.link,
    extLink: r.ext_link,
    summary: r.summary,
  }));
}

export function enrichTargets(sinceHours: number): EnrichTarget[] {
  return selectEnrichTargets(db, sinceHours);
}

/**
 * 写回补料结果。失败/跳过也要写（空正文 + 打时间戳）：无人值守任务里
 * 反复重试坏链接只会拖慢主流程。按 id 更新，同 link 的所有 topic 行一起生效。
 */
export function saveEnrichment(id: string, enrichedSummary: string): void {
  db.prepare(`UPDATE items SET enriched_summary = ?, enriched_at = ? WHERE id = ?`).run(
    enrichedSummary,
    new Date().toISOString(),
    id,
  );
}
