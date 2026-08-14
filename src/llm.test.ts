import { afterEach, describe, expect, test } from "bun:test";
import { chatDetailed, isCompleteFinishReason } from "./llm";

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.DEEPSEEK_API_KEY;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey == null) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = originalApiKey;
});

describe("chatDetailed", () => {
  test("保留 API 的截断状态与 token 用量，而不是只返回半段正文", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = ((_, init) => {
      payload = JSON.parse(String(init?.body));
      return Promise.resolve(new Response(JSON.stringify({
        choices: [{ finish_reason: "length", message: { content: "半句未完" } }],
        usage: { prompt_tokens: 123, completion_tokens: 32000, total_tokens: 32123 },
      }), { headers: { "Content-Type": "application/json" } }));
    }) as typeof fetch;

    const result = await chatDetailed("system", "user");

    expect(payload?.max_tokens).toBe(32000);
    expect(result).toEqual({
      content: "半句未完",
      finishReason: "length",
      usage: { prompt_tokens: 123, completion_tokens: 32000, total_tokens: 32123 },
    });
    expect(isCompleteFinishReason(result.finishReason)).toBe(false);
    expect(isCompleteFinishReason("stop")).toBe(true);
  });

  test("编辑型调用可以关闭 thinking，并不再发送 reasoning_effort", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = ((_, init) => {
      payload = JSON.parse(String(init?.body));
      return Promise.resolve(new Response(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: "完成" } }],
      }), { headers: { "Content-Type": "application/json" } }));
    }) as typeof fetch;

    await chatDetailed("system", "user", { thinking: "disabled" });

    expect(payload?.thinking).toEqual({ type: "disabled" });
    expect(payload?.reasoning_effort).toBeUndefined();
    expect(payload?.temperature).toBe(0.4);
  });
});
