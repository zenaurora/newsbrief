import { describe, expect, test } from "bun:test";
import { htmlToText } from "./enrich";

describe("htmlToText", () => {
  test("保留文章段落并剔除导航、脚本和页脚", () => {
    const html = `
      <nav>站点导航</nav>
      <article>
        <h1>Move 与 Pin</h1>
        <p>旧设计解决了固定地址的问题。</p>
        <script>window.noise = true</script>
        <p>新方案重新划分职责，并保留 AT&amp;T 与 &copy; 这类实体。</p>
        <aside>相关推荐</aside>
      </article>
      <footer>版权页脚</footer>
    `;

    const text = htmlToText(html);

    expect(text).toContain("Move 与 Pin\n旧设计解决了固定地址的问题。");
    expect(text).toContain("新方案重新划分职责，并保留 AT&T 与 &copy; 这类实体。");
    expect(text).not.toContain("站点导航");
    expect(text).not.toContain("window.noise");
    expect(text).not.toContain("相关推荐");
    expect(text).not.toContain("版权页脚");
  });
});
