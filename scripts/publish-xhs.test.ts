import { describe, expect, test } from "bun:test";
import { buildNote } from "./publish-xhs";

describe("buildNote", () => {
  test("不受人为字数预算限制，完整输出全部条目", () => {
    const firstDescription = "旧方案有明确限制，新方案调整了设计边界，并交代了改进结果。".repeat(90);
    const secondDescription = "这条内容不应被截成半段。".repeat(180);
    const body = `## 今日速览
今天有一项设计变化。

### 技术提案
- **[第一条](https://example.com/one)** — ${firstDescription}
- **[第二条](https://example.com/two)** — ${secondDescription}`;

    const { note } = buildNote("2026-08-05", "rust", body);

    expect(note).toContain(firstDescription);
    expect(note).toContain("第二条");
    expect(note).toContain(secondDescription);
    expect(note).not.toMatch(/剩下 \d+ 条不展开了/);
    expect(note.length).toBeGreaterThan(4800);
  });
});
