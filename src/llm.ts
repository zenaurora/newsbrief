import { requireEnv } from "./config";

const API_URL = "https://api.deepseek.com/chat/completions";
const MODEL = process.env.DEEPSEEK_MODEL ?? "deepseek-v4-flash";
/**
 * thinking 模式下推理 token 和可见正文共用 completion 预算。
 * 32k 给日报正文和第二遍改写留出余量；可用环境变量按模型上限覆盖。
 */
const MAX_TOKENS = Number.parseInt(process.env.DEEPSEEK_MAX_TOKENS ?? "32000", 10);

export interface ChatResult {
  content: string;
  finishReason: string | null;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/** 只有 API 明确返回 `stop` 才算完整响应；缺失元数据也不能静默落盘。 */
export function isCompleteFinishReason(reason: string | null | undefined): boolean {
  return reason === "stop";
}

export async function chatDetailed(system: string, user: string): Promise<ChatResult> {
  const apiKey = requireEnv("DEEPSEEK_API_KEY");
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    // 无人值守的定时任务，必须有超时兜底，防止连接挂起堆积进程；thinking 模式会先推理
    // 再出正文，耗时明显变长，所以给到 10 分钟
    signal: AbortSignal.timeout(600_000),
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      // 开启深度推理：日报是无人值守产出，质量优先于延迟
      thinking: { type: "enabled" },
      reasoning_effort: "high",
      temperature: 0.4,
      max_tokens: MAX_TOKENS,
    }),
  });
  if (!res.ok) {
    throw new Error(`DeepSeek API ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    choices: Array<{
      finish_reason?: string | null;
      message?: { content?: string | null };
    }>;
    usage?: ChatResult["usage"];
  };
  const choice = data.choices[0];
  return {
    content: choice?.message?.content ?? "",
    finishReason: choice?.finish_reason ?? null,
    usage: data.usage,
  };
}

/** 保留原有字符串接口，其他调用方不必感知响应元数据。 */
export async function chat(system: string, user: string): Promise<string> {
  return (await chatDetailed(system, user)).content;
}
