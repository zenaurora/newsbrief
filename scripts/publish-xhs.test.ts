import { describe, expect, test } from "bun:test";
import {
  XHS_MAX_DOCUMENT_CHARS,
  buildNotes,
  countCharacters,
  noteDocument,
} from "./publish-xhs";

describe("buildNotes", () => {
  test("未达到阈值时生成一篇，并完整输出全部条目", () => {
    const firstDescription = "旧方案有明确限制，新方案调整了设计边界，并交代了改进结果。".repeat(90);
    const secondDescription = "这条内容不应被截成半段。".repeat(80);
    const body = `## 今日速览
今天有一项设计变化。

### 技术提案
- **[第一条](https://example.com/one)** — ${firstDescription}
- **[第二条](https://example.com/two)** — ${secondDescription}`;

    const [result] = buildNotes("2026-08-05", "rust", body);

    expect(result.totalParts).toBe(1);
    expect(result.note).toContain(firstDescription);
    expect(result.note).toContain("第二条");
    expect(result.note).toContain(secondDescription);
    expect(result.note).not.toMatch(/剩下 \d+ 条不展开了/);
  });

  test("整份文档超过 9000 字时按完整条目均衡拆成上下篇", () => {
    const descriptions = ["甲", "乙", "丙", "丁"].map((char) => char.repeat(2600));
    const body = `## 今日速览
今天有四项更新。

## 技术提案
${descriptions.map((desc, index) =>
  `- **[第 ${index + 1} 条](https://example.com/${index + 1})** — ${desc}`).join("\n")}`;

    const notes = buildNotes("2026-08-18", "rust", body);

    expect(notes).toHaveLength(2);
    expect(notes.map((note) => note.title)).toEqual([
      "Rust 日报 08-18（上）",
      "Rust 日报 08-18（下）",
    ]);
    for (const note of notes) {
      expect(countCharacters(noteDocument(note))).toBeLessThanOrEqual(XHS_MAX_DOCUMENT_CHARS);
      expect(note.note).toContain("【技术提案】");
    }
    for (const [index, desc] of descriptions.entries()) {
      const occurrences = notes.filter((note) => note.note.includes(desc)).length;
      expect(occurrences).toBe(1);
      expect(notes.some((note) => note.note.includes(`第 ${index + 1} 条`))).toBe(true);
    }
    const lengths = notes.map((note) => countCharacters(noteDocument(note)));
    expect(Math.abs(lengths[0] - lengths[1])).toBeLessThan(300);
  });

  test("条目过多时即使总字数较短也拆分", () => {
    const body = `## 今日速览
三条简讯。

## 简讯
${[1, 2, 3].map((index) =>
  `- **[第 ${index} 条](https://example.com/${index})** — 摘要 ${index}`).join("\n")}`;

    const notes = buildNotes("2026-08-18", "racing", body, { maxItemsPerNote: 2 });

    expect(notes).toHaveLength(2);
    const itemCounts = notes.map((note) => (note.note.match(/^▸/gm) ?? []).length);
    expect(itemCounts.reduce((sum, count) => sum + count, 0)).toBe(3);
    expect(Math.max(...itemCounts)).toBe(2);
  });

  test("单条资讯自身超限时明确失败，不静默截断", () => {
    const body = `## 今日速览
速览。

## 更新
- **[超长条目](https://example.com/long)** — ${"很长".repeat(100)}`;

    expect(() => buildNotes("2026-08-18", "rust", body, { maxDocumentChars: 100 }))
      .toThrow("无法在不截断摘要的前提下拆分");
  });
});
