export type SourceType = "rss" | "github-pulls";

export interface SourceConfig {
  id: string;
  name: string;
  type: SourceType;
  /** RSS/Atom feed 地址（type=rss 时必填） */
  url?: string;
  /** GitHub 仓库 owner/repo（type=github-pulls 时必填） */
  repo?: string;
}

export interface TopicConfig {
  id: string;
  name: string;
  sources: SourceConfig[];
}

export interface SourcesFile {
  topics: TopicConfig[];
}

/** 采集到的一条资讯，入库前的统一形态 */
export interface FeedItem {
  /** link 的 hash，作为去重主键 */
  id: string;
  topic: string;
  sourceId: string;
  sourceName: string;
  title: string;
  link: string;
  /** ISO 时间字符串，取不到时用抓取时间 */
  publishedAt: string;
  /** 纯文本摘要片段，已截断 */
  summary: string;
  /** 送入日报模型的材料来源：抓到的文章正文，或 feed/API 自带摘要 */
  contentKind?: "article" | "feed";
  /** Reddit 链接帖的 [link] 外链目标，供补料阶段抓正文；非链接帖为空 */
  extLink?: string;
}
