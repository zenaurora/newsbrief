import { requireEnv } from "./config";

const API_URL = "https://api.deepseek.com/chat/completions";
// 显式模型名，不用 deepseek-chat 别名——别名的指向由 DeepSeek 控制（实测当前解析到
// v4-flash），指向变了日报质量会无声变化。可用 DEEPSEEK_MODEL 环境变量覆盖。
const MODEL = process.env.DEEPSEEK_MODEL ?? "deepseek-v4-pro";

export async function chat(system: string, user: string): Promise<string> {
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
      max_tokens: 12000,
    }),
  });
  if (!res.ok) {
    throw new Error(`DeepSeek API ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as {
    choices: Array<{ message: { content: string } }>;
  };
  return data.choices[0]?.message?.content ?? "";
}
