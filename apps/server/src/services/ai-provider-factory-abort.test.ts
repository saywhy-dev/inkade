import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import { generateText } from "ai";
import { createChatLanguageModel } from "./ai-provider-factory.ts";
import { createEmbeddingProviderFromEnv } from "./semantic/embedding-providers.ts";

interface StallingUpstream {
  readonly url: string;
  readonly closed: () => boolean;
  readonly close: () => Promise<void>;
}

async function startStallingUpstream(): Promise<StallingUpstream> {
  let closed = false;
  const server = net.createServer((socket) => {
    socket.on("close", () => {
      closed = true;
    });
    socket.on("data", () => {
      socket.write("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n");
      socket.write("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"stalled\"}}]}\n\n");
      // Never finish the response body.
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("stalling upstream did not bind a TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    closed: () => closed,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      }),
  };
}

async function waitForClose(upstream: StallingUpstream): Promise<boolean> {
  const deadline = Date.now() + 2_000;
  while (!upstream.closed() && Date.now() < deadline) {
    await Bun.sleep(20);
  }
  return upstream.closed();
}

function restoreEnv(name: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

const previousAllowPrivate = process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;

afterEach(() => {
  restoreEnv("INKADE_ALLOW_PRIVATE_AI_ENDPOINTS", previousAllowPrivate);
});

describe("AI SDK default transport abort teardown", () => {
  test("generateText abort closes the provider socket through the default pinned fetch", async () => {
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    const upstream = await startStallingUpstream();
    try {
      const model = createChatLanguageModel({
        provider: "openai",
        baseUrl: upstream.url,
        model: "mock-model",
        apiKey: "sk-default-fetch-test",
      });
      let rejected = false;
      try {
        await generateText({
          model,
          prompt: "hello",
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(120),
        });
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
      expect(await waitForClose(upstream)).toBe(true);
    } finally {
      await upstream.close();
    }
  });

  test("embed abort closes the provider socket through the env embedding provider", async () => {
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    const previous = {
      provider: process.env.INKADE_EMBEDDING_PROVIDER,
      baseUrl: process.env.INKADE_EMBEDDING_BASE_URL,
      apiKey: process.env.INKADE_EMBEDDING_API_KEY,
      model: process.env.INKADE_EMBEDDING_MODEL,
      timeout: process.env.INKADE_EMBEDDING_REQUEST_TIMEOUT_MS,
    };
    const upstream = await startStallingUpstream();
    process.env.INKADE_EMBEDDING_PROVIDER = "openai-compatible";
    process.env.INKADE_EMBEDDING_BASE_URL = upstream.url;
    process.env.INKADE_EMBEDDING_API_KEY = "sk-embed-default-fetch-test";
    process.env.INKADE_EMBEDDING_MODEL = "text-embedding-3-small";
    process.env.INKADE_EMBEDDING_REQUEST_TIMEOUT_MS = "120";
    try {
      let rejected = false;
      try {
        await createEmbeddingProviderFromEnv().embed("hello");
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
      expect(await waitForClose(upstream)).toBe(true);
    } finally {
      await upstream.close();
      restoreEnv("INKADE_EMBEDDING_PROVIDER", previous.provider);
      restoreEnv("INKADE_EMBEDDING_BASE_URL", previous.baseUrl);
      restoreEnv("INKADE_EMBEDDING_API_KEY", previous.apiKey);
      restoreEnv("INKADE_EMBEDDING_MODEL", previous.model);
      restoreEnv("INKADE_EMBEDDING_REQUEST_TIMEOUT_MS", previous.timeout);
    }
  });
});
