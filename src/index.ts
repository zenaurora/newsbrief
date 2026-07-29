import { fetchAll } from "./fetcher";
import { enrichAll } from "./enrich";
import { digestAll } from "./digest";

const HELP = `newsbrief — Rust / 赛车资讯采集与日报生成

用法:
  bun run src/index.ts fetch    只采集入库
  bun run src/index.ts enrich   只给贫摘要条目抓外链正文补料
  bun run src/index.ts digest   补料 + 用库存内容生成日报
  bun run src/index.ts run      采集 + 补料 + 生成日报（定时任务用这个）
`;

const cmd = process.argv[2];

switch (cmd) {
  case "fetch":
    console.log("开始采集…");
    await fetchAll();
    break;
  case "enrich":
    console.log("开始补料…");
    await enrichAll();
    break;
  case "digest":
    console.log("开始补料…");
    await enrichAll();
    console.log("开始生成日报…");
    await digestAll();
    break;
  case "run":
    console.log("开始采集…");
    await fetchAll();
    console.log("开始补料…");
    await enrichAll();
    console.log("开始生成日报…");
    await digestAll();
    break;
  default:
    console.log(HELP);
    process.exit(cmd ? 1 : 0);
}
