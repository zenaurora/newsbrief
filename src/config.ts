import { resolve } from "node:path";
import type { SourcesFile } from "./types";
import sourcesJson from "../config/sources.json";

export const ROOT = resolve(import.meta.dir, "..");
export const DATA_DIR = resolve(ROOT, "data");
export const DIGEST_DIR = resolve(ROOT, "digests");
export const DB_PATH = resolve(DATA_DIR, "newsbrief.sqlite");

export const sources = sourcesJson as SourcesFile;

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`缺少环境变量 ${name}，请参考 .env.example 配置 .env`);
    process.exit(1);
  }
  return v;
}
