# Vendored 第三方文件（均为 MIT 许可，未修改）

| 文件 | 来源 | commit |
|---|---|---|
| `ai-detector.cjs` | [conorbronsdon/avoid-ai-writing](https://github.com/conorbronsdon/avoid-ai-writing) `detector/patterns.js` | `27156c7` |
| `anti-slop-system-prompt.md` | [coderjatin/anti-slop-writing](https://github.com/coderjatin/anti-slop-writing) `english/system-prompt.md` | `4f75198` |

- `ai-detector.cjs`：45 类 AI 写作痕迹检测引擎（零依赖，Node/浏览器通用），
  由 `src/humanize.ts` 的 `scoreAiFlavor()` 调用，负责英文词汇与结构指纹检测。
- `anti-slop-system-prompt.md`：反 AI 腔写作规则集，作为 `HUMANIZE_SYSTEM`
  改写提示的规则主体，前置中文包装层见 `src/humanize.ts`。

升级方式：从上游仓库重新拷贝对应文件并更新本表 commit 号。
