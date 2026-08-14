import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { selectEnrichTargets } from "./store";

describe("selectEnrichTargets", () => {
  test("只补料抓取窗口内且发布时间不超过 7 天的候选", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE items (
        id TEXT NOT NULL,
        topic TEXT NOT NULL,
        link TEXT NOT NULL,
        ext_link TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        enriched_at TEXT,
        digested_at TEXT,
        fetched_at TEXT NOT NULL,
        published_at TEXT NOT NULL
      );
    `);
    const insert = db.prepare(`
      INSERT INTO items
        (id, topic, link, summary, fetched_at, published_at)
      VALUES (?, 'rust', ?, 'summary', ?, ?)
    `);
    const now = Date.parse("2026-08-08T08:00:00.000Z");
    const fetchedAt = "2026-08-08T07:00:00.000Z";
    insert.run("fresh", "https://example.com/fresh", fetchedAt, "2026-08-07T08:00:00.000Z");
    insert.run("historical", "https://example.com/historical", fetchedAt, "2026-07-01T08:00:00.000Z");

    const targets = selectEnrichTargets(db, 36, now);

    expect(targets.map((target) => target.id)).toEqual(["fresh"]);
    db.close();
  });
});
