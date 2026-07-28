import { requireEnv } from "./config";

const API_URL = "https://api.deepseek.com/chat/completions";
const MODEL = "deepseek-chat";

export async function chat(system: string, user: string): Promise<string> {
  const apiKey = requireEnv("DEEPSEEK_API_KEY");
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    // 无人值守的定时任务，必须有超时兜底，防止连接挂起堆积进程
    signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.4,
      max_tokens: 4000,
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
