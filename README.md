# newsbrief

定时采集 **Rust** 和 **赛车/模拟器**（iRacing、F1、GT3、外设）两个领域的资讯，
尽量抓取每篇文章的正文，再用 DeepSeek 筛选、摘要，每天生成中文日报 Markdown，
供博客 / 小红书等渠道人工审核后发布。

## 流程

```
RSS/GitHub 信源 → SQLite 去重入库 → 原文正文补料 → DeepSeek 筛选+摘要 → digests/YYYY-MM-DD-<topic>.md
```

## 快速开始

```sh
bun install
cp .env.example .env   # 填入 DEEPSEEK_API_KEY

bun run fetch          # 只采集入库（不消耗 API）
bun run enrich         # 给待处理条目抓取文章正文（不消耗 API）
bun run digest         # 用库存内容生成日报
bun run all            # 采集 + 补料 + 日报，一步到位
bun run xhs            # 从日报生成小红书文案
bun run blog           # 从日报生成博客内容
```

日报输出在 `digests/`，每个主题一份，例如 `2026-07-27-rust.md`。

生成时每个主题默认最多处理 120 条（可用 `NEWSBRIEF_MAX_ITEMS` 调整）：不超过
24 条时直接生成；超过 24 条时按每批 24 条先生成候选稿，再统一合并、跨批去重并写
「今日速览」。通过校验的阶段草稿缓存在 `data/draft-cache/`，后续批次或合并失败时，
相同输入重跑不会再次调用已经完成的批次。合并与人味改写属于编辑任务，默认关闭
DeepSeek thinking；原始材料筛选仍使用高推理。同一天已有日报时默认跳过，避免手动
重跑用少量增量覆盖完整文件；确需重做可运行
`NEWSBRIEF_OVERWRITE_DIGEST=1 bun run digest`。

运行 `bun run xhs` 会从完整日报生成小红书纯文本。整份 txt（含标题）超过
9000 字，或最终收录超过 40 条时，会按完整资讯条目尽量均衡地拆成上、下篇；极端
情况下会继续拆成更多篇。第一篇仍使用原文件名，后续依次增加 `-part2`、`-part3`
后缀。完整日报和博客文章不会被拆分。可用 `NEWSBRIEF_XHS_MAX_CHARS` 与
`NEWSBRIEF_XHS_MAX_ITEMS` 调整阈值；已有旧文案需加 `--force` 才会重新生成分篇，
例如 `bun run xhs --force`。

## 定时运行（launchd）

```sh
cp launchd/com.mkh.newsbrief.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.mkh.newsbrief.plist
# 手动触发一次验证：
launchctl start com.mkh.newsbrief
```

默认每天 08:00 运行，日志在 `data/launchd.log`。
注意：launchd 不读 `.env` 之外的 shell 环境，`.env` 由 Bun 在工作目录自动加载，无需额外配置。

## 信源管理

信源都在 [config/sources.json](config/sources.json)，两类：

- `rss`：任何 RSS/Atom feed
- `github-pulls`：GitHub 仓库的 open PR 列表（用于「新 RFC 提案」这类以 PR 形式出现的内容），
  可选配置 `GITHUB_TOKEN` 提升 API 限额

添加 YouTube 频道（外设测评等）：feed 地址为
`https://www.youtube.com/feeds/videos.xml?channel_id=<频道ID>`，频道 ID 在频道页源码里搜 `channelId`。

添加 B站 UP 主：需要自建/公共 RSSHub 实例，路由 `/bilibili/user/video/<uid>`。

### 已知信源情况

- Reddit 对匿名拉取限流严格，代码里已做同域串行 + 10s 间隔 + 429 重试，偶尔仍会失败，下次运行会补回（内容按 link 去重，不会重复）
- OverTake.gg / RaceFans / Autosport 有 Cloudflare 拦截无法直连，已用 Boxthislap 等替代；如需这几个源，走 RSSHub 代理

## 后续路线（未实现）

- [ ] Rust tracking issue 更新动态（GitHub API 轮询 issue timeline）
- [ ] iRacing 论坛 Release Notes 抓取
- [ ] 日报自动 commit 到 astro-erudite 博客仓库
- [ ] 小红书发布对接（建议保留人工确认，避免封号风险）
