import { requireEnv } from "./config";

const API_URL = "https://api.deepseek.com/chat/completions";
const MODEL = process.env.DEEPSEEK_MODEL ?? "deepseek-v4-flash";
/**
 * thinking 模式下推理 token 和可见正文共用 completion 预算。
 * 32k 给日报正文和第二遍改写留出余量；可用环境变量按模型上限覆盖。
 */
const MAX_TOKENS = Number.parseInt(process.env.DEEPSEEK_MAX_TOKENS ?? "32000", 10);
const configuredTimeoutMs = Number.parseInt(process.env.DEEPSEEK_TIMEOUT_MS ?? "600000", 10);
const DEFAULT_TIMEOUT_MS = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
  ? configuredTimeoutMs
  : 600_000;

export interface ChatRequestOptions {
  thinking?: "enabled" | "disabled";
  reasoningEffort?: "low" | "high" | "xhigh" | "max";
  maxTokens?: number;
  timeoutMs?: number;
}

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

export async function chatDetailed(
  system: string,
  user: string,
  options: ChatRequestOptions = {},
): Promise<ChatResult> {
  const apiKey = requireEnv("DEEPSEEK_API_KEY");
  const thinking = options.thinking ?? "enabled";
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;
  const body: Record<string, unknown> = {
    model: MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    thinking: { type: thinking },
    max_tokens: options.maxTokens ?? MAX_TOKENS,
  };
  if (thinking === "enabled") {
    body.reasoning_effort = options.reasoningEffort ?? "high";
  } else {
    // DeepSeek 的 thinking 模式会忽略 temperature；关闭 thinking 的编辑型调用才设置它。
    body.temperature = 0.4;
  }

  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    // 无人值守任务保留请求级超时；合并/改写关闭 thinking 后通常会明显快于原来的 10 分钟上限。
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(body),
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
