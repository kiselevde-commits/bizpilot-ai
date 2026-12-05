import { describe, expect, it, vi, afterEach } from "vitest";
import {
  MockAIProvider,
  buildAIProvider,
  isAIProviderConfigured,
  isMockAiEnabled,
  AIProviderError,
  MAX_AI_RESPONSE_BODY_BYTES,
} from "@/lib/ai/provider";
import type { AIAnalysisResult, GenerateReplyResult } from "@/lib/ai/provider";
import { AIAnalysisResponseSchema } from "@/lib/ai/schema";
import { GenerateReplyResponseSchema } from "@/lib/ai/schema";

describe("OpenAICompatibleProvider JSON parsing", () => {
  const config = {
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    model: "test-model",
    timeoutMs: 1000,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("extracts draftReply from fenced JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '```json\n{"draftReply":"Здравствуйте!"}\n```' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const provider = buildAIProvider(config, false);
    const result = await provider.generateReply({
      text: "Текст",
      systemPrompt: "system",
      maxOutputTokens: 100,
    });

    expect(result.result.draftReply).toBe("Здравствуйте!");
  });

  it("extracts analysis from plain JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"summary":"ok","leadScore":10}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const provider = buildAIProvider(config, false);
    const result = await provider.analyze({
      text: "Текст",
      systemPrompt: "system",
      maxOutputTokens: 100,
    });

    expect(result.result.summary).toBe("ok");
  });

  it("throws AIProviderError on invalid JSON content", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
    );

    const provider = buildAIProvider(config, false);

    await expect(
      provider.generateReply({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toBeInstanceOf(AIProviderError);
  });
});

describe("AI provider configuration", () => {
  const settings = {
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    model: "test-model",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requires baseUrl, apiKey and model", () => {
    expect(isAIProviderConfigured(settings)).toBe(true);
    expect(isAIProviderConfigured({ ...settings, baseUrl: "" })).toBe(false);
    expect(isAIProviderConfigured({ ...settings, apiKey: "   " })).toBe(false);
    expect(isAIProviderConfigured({ ...settings, model: undefined })).toBe(false);
  });

  it("treats whitespace-only values as missing at runtime", () => {
    expect(() =>
      buildAIProvider({ ...settings, baseUrl: "\t", model: "  ", timeoutMs: 1000 }, false),
    ).toThrowError(expect.objectContaining({ code: "AI_NOT_CONFIGURED" }));

    expect(() =>
      buildAIProvider({ ...settings, apiKey: " ", timeoutMs: 1000 }, false),
    ).toThrowError(expect.objectContaining({ code: "AI_NOT_CONFIGURED" }));
  });

  it("trims settings before building the runtime provider", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"draftReply":"ok"}' } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = buildAIProvider(
      {
        baseUrl: "  https://example.test/v1/  ",
        apiKey: "  test-key  ",
        model: "  test-model  ",
        timeoutMs: 1000,
      },
      false,
    );

    await provider.generateReply({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 });

    expect(provider.model).toBe("test-model");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/v1/chat/completions",
      expect.objectContaining({
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-key" },
      }),
    );
  });
});

describe("MockAIProvider", () => {
  const provider = new MockAIProvider();

  it("имеет имя 'mock'", () => {
    expect(provider.name).toBe("mock");
    expect(provider.model).toBe("mock");
  });

  describe("analyze", () => {
    it("возвращает валидный результат анализа", async () => {
      const result = await provider.analyze({
        text: "Заявка на разработку CRM",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.result).toMatchObject({
        summary: expect.any(String),
        leadScore: expect.any(Number),
        category: expect.any(String),
        intent: expect.any(String),
        priority: expect.any(String),
        scoreBreakdown: expect.any(Object),
        justification: expect.any(String),
        factors: expect.any(Array),
        recommendations: expect.any(Array),
        risks: expect.any(Array),
        missingInfo: expect.any(Array),
      });

      const validation = AIAnalysisResponseSchema.safeParse(result.result);
      expect(validation.success).toBe(true);
    });

    it("leadScore в диапазоне 0-100", async () => {
      const result = await provider.analyze({
        text: "Текст",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.result.leadScore).toBeGreaterThanOrEqual(0);
      expect(result.result.leadScore).toBeLessThanOrEqual(100);
    });

    it("расчёт токенов", async () => {
      const text = "Привет, мир!".repeat(100);
      const result = await provider.analyze({
        text,
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.tokensInput).toBe(Math.ceil(text.length / 4));
      expect(result.tokensOutput).toBe(50);
    });

    it("сводка упоминает длину текста", async () => {
      const text = "Тестовая заявка";
      const result = await provider.analyze({
        text,
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.result.summary).toContain(text.length.toString());
    });

    it("извлекает email и телефон, если они есть в тексте", async () => {
      const text =
        "Нужна интеграция. Контакт: Иван Иванов, ivan@example.com, +7 999 000-11-22.";

      const result = await provider.analyze({
        text,
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.result.extractedContacts).toEqual({
        name: null,
        company: null,
        email: "ivan@example.com",
        phone: "+7 999 000-11-22",
      });
    });

    it("не выдумывает контакты, если их нет в тексте", async () => {
      const result = await provider.analyze({
        text: "Заявка на автоматизацию процессов без контактов.",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.result.extractedContacts).toBeUndefined();
    });

    it("массивы не пустые и содержат строки", async () => {
      const result = await provider.analyze({
        text: "Текст",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      for (const field of ["factors", "recommendations", "risks", "missingInfo"] as const) {
        const arr = result.result[field];
        expect(Array.isArray(arr)).toBe(true);
        expect(arr.length).toBeGreaterThan(0);
        arr.forEach((item) => expect(typeof item).toBe("string"));
      }
    });

    it("определяет тип результата", () => {
      const result: AIAnalysisResult = {
        summary: "s",
        leadScore: 50,
        category: "other",
        intent: "info",
        priority: "MEDIUM",
        scoreBreakdown: {},
        justification: "j",
        factors: [],
        recommendations: [],
        risks: [],
        missingInfo: [],
      };
      expect(result.summary).toBe("s");
    });
  });

  describe("generateReply", () => {
    it("возвращает валидный черновик ответа", async () => {
      const result = await provider.generateReply({
        text: "Заявка",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      const validation = GenerateReplyResponseSchema.safeParse(result.result);
      expect(validation.success).toBe(true);
    });

    it("draftReply не превышает 800 символов", async () => {
      const result = await provider.generateReply({
        text: "Текст",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.result.draftReply.length).toBeLessThanOrEqual(800);
    });

    it("расчёт токенов", async () => {
      const text = "Текст заявки";
      const result = await provider.generateReply({
        text,
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(result.tokensInput).toBe(Math.ceil(text.length / 4));
      expect(result.tokensOutput).toBe(30);
    });

    it("для пустого текста возвращает ответ", async () => {
      const result = await provider.generateReply({
        text: "",
        systemPrompt: "system",
        maxOutputTokens: 4000,
      });

      expect(typeof result.result.draftReply).toBe("string");
    });

    it("определяет тип результата", () => {
      const result: GenerateReplyResult = { draftReply: "ответ" };
      expect(result.draftReply).toBe("ответ");
    });
  });
});

describe("OpenAICompatibleProvider response handling", () => {
  const config = {
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    model: "test-model",
    timeoutMs: 1000,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function stubJsonResponse(payload: unknown) {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends already-wrapped user text without adding a second marker pair", async () => {
    const fetchMock = stubJsonResponse({
      choices: [{ message: { content: '{"draftReply":"ok"}' } }],
    });
    const wrapped = "<<<USER_INPUT>>>\nТекст\n<<<END_USER_INPUT>>>";

    const provider = buildAIProvider(config, false);
    await provider.generateReply({ text: wrapped, systemPrompt: "system", maxOutputTokens: 100 });

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(init.body as string) as {
      messages: Array<{ role: string; content: string }>;
    };

    expect(body.messages[1]!.content).toBe(wrapped);
    expect(body.messages[1]!.content.match(/<<<USER_INPUT>>>/g)).toHaveLength(1);
    expect(body.messages[1]!.content.match(/<<<END_USER_INPUT>>>/g)).toHaveLength(1);
  });

  it("never embeds the provider error body in the error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("SECRET_BODY_MARKER", { status: 500 })),
    );

    const provider = buildAIProvider(config, false);

    let thrown: unknown;
    try {
      await provider.generateReply({
        text: "Текст",
        systemPrompt: "system",
        maxOutputTokens: 100,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AIProviderError);
    const providerError = thrown as AIProviderError;
    expect(providerError.status).toBe(500);
    expect(providerError.message).toBe("AI provider error: HTTP 500");
    expect(providerError.message).not.toContain("SECRET_BODY_MARKER");
  });

  it("marks a length-truncated response as invalid-response", async () => {
    stubJsonResponse({
      choices: [{ message: { content: '{"draftReply":"ok"}' }, finish_reason: "length" }],
    });

    const provider = buildAIProvider(config, false);

    await expect(
      provider.generateReply({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({
      name: "AIProviderError",
      message: "AI provider response truncated",
      kind: "invalid-response",
    });
  });

  it("marks invalid JSON content as invalid-response", async () => {
    stubJsonResponse({ choices: [{ message: { content: "not json" } }] });

    const provider = buildAIProvider(config, false);

    await expect(
      provider.generateReply({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("rejects a response body above the size cap without leaking it", async () => {
    const oversized = "x".repeat(MAX_AI_RESPONSE_BODY_BYTES + 1);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(oversized, { status: 200 })));

    const provider = buildAIProvider(config, false);

    await expect(
      provider.analyze({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({ message: "AI provider response body too large" });
  });

  it("rejects early when content-length exceeds the size cap", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const response = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": String(MAX_AI_RESPONSE_BODY_BYTES + 1) }),
      body: { cancel },
      arrayBuffer: vi.fn(),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const provider = buildAIProvider(config, false);

    await expect(
      provider.analyze({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({ message: "AI provider response body too large" });
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects an oversized streamed body without content-length and cancels the reader", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_AI_RESPONSE_BODY_BYTES + 1));
      },
      cancel,
    });
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: stream,
      arrayBuffer: vi.fn(),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const provider = buildAIProvider(config, false);

    await expect(
      provider.analyze({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({ message: "AI provider response body too large" });
    expect(cancel).toHaveBeenCalled();
    expect(response.arrayBuffer).not.toHaveBeenCalled();
  });

  it("parses a normal streamed body without allocating it through arrayBuffer", async () => {
    const encoded = new TextEncoder().encode(
      JSON.stringify({ choices: [{ message: { content: '{"draftReply":"ok"}' } }] }),
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: stream,
      arrayBuffer: vi.fn(() => {
        throw new Error("arrayBuffer must not be used for a streamed body");
      }),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const provider = buildAIProvider(config, false);
    const result = await provider.generateReply({
      text: "Текст",
      systemPrompt: "system",
      maxOutputTokens: 100,
    });

    expect(result.result.draftReply).toBe("ok");
    expect(response.arrayBuffer).not.toHaveBeenCalled();
  });

  it("keeps the timeout armed for a hanging streamed body", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start() {
        // Never enqueue or close: the read must be interrupted by the timeout.
      },
    });
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: stream,
      arrayBuffer: vi.fn(),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const provider = buildAIProvider({ ...config, timeoutMs: 20 }, false);

    await expect(
      provider.analyze({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(response.arrayBuffer).not.toHaveBeenCalled();
  });

  it("keeps the timeout armed while the response body is being read", async () => {
    const hangingResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(hangingResponse));

    const provider = buildAIProvider({ ...config, timeoutMs: 20 }, false);

    await expect(
      provider.analyze({ text: "Текст", systemPrompt: "system", maxOutputTokens: 100 }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("isMockAiEnabled / production mock guard", () => {
  const settings = {
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    model: "test-model",
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("enables mock only in non-production environments", () => {
    expect(
      isMockAiEnabled({ AI_PROVIDER: "mock", ALLOW_MOCK_AI: "true", NODE_ENV: "test" }),
    ).toBe(true);
    expect(
      isMockAiEnabled({ AI_PROVIDER: "mock", ALLOW_MOCK_AI: "true", NODE_ENV: "development" }),
    ).toBe(true);
    expect(
      isMockAiEnabled({ AI_PROVIDER: "mock", ALLOW_MOCK_AI: "true", NODE_ENV: "production" }),
    ).toBe(false);
    expect(isMockAiEnabled({ AI_PROVIDER: "mock", ALLOW_MOCK_AI: "false" })).toBe(false);
    expect(isMockAiEnabled({ AI_PROVIDER: "openai-compatible", ALLOW_MOCK_AI: "true" })).toBe(
      false,
    );
    expect(isMockAiEnabled({})).toBe(false);
  });

  it("refuses to build a mock provider in production", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(() => buildAIProvider({ ...settings, timeoutMs: 1000 }, true)).toThrowError(
      expect.objectContaining({
        code: "AI_NOT_CONFIGURED",
        message: "Mock AI provider is not allowed in production",
      }),
    );
  });
});
