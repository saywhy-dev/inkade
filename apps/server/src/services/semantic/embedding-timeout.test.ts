import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { cleanupAllTestServers, startTestServer } from "../../test/harness.ts";

afterEach(cleanupAllTestServers);

function restoreEnv(name: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

describe("semantic search embedding timeout", () => {
  test("falls back to local/FTS results when the embedding body stalls after headers", async () => {
    let stall = false;
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        if (!req.url.endsWith("/embeddings")) return Response.json({ ok: true });
        if (stall) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(" "));
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        await req.text();
        return Response.json({
          object: "list",
          data: [{ object: "embedding", index: 0, embedding: Array.from({ length: 128 }, () => 0.01) }],
          model: "mock-embed",
        });
      },
    });

    const previousAllowPrivate = process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
    const previousTimeout = process.env.INKADE_EMBEDDING_REQUEST_TIMEOUT_MS;
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    process.env.INKADE_EMBEDDING_REQUEST_TIMEOUT_MS = "700";

    try {
      const { baseUrl } = await startTestServer({
        prefix: "inkade-embedding-timeout-test-",
        enableBriefingScheduler: false,
      });
      const headers = {
        "content-type": "application/json",
        "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      };
      const spaces = (await (
        await fetch(`${baseUrl}/api/v1/spaces`, { headers })
      ).json()) as { spaces?: { id?: string }[] };
      const spaceId = spaces.spaces?.[0]?.id ?? "spc_inbox";

      await fetch(`${baseUrl}/api/v1/documents`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          spaceId,
          kind: "article",
          title: "Offline sync design",
          contentMarkdown: "# Offline sync\n\nThe offline sync engine reconciles device queues.",
        }),
      });
      await fetch(`${baseUrl}/api/v1/ai/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          enabled: true,
          provider: "custom",
          baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          model: "mock-model",
          apiKey: "test-key",
          embeddingProvider: "openai-compatible",
          embeddingBaseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          embeddingModel: "mock-embed",
          embeddingApiKey: "test-key",
        }),
      });
      await fetch(`${baseUrl}/api/v1/search/reindex`, { method: "POST", headers });
      await Bun.sleep(800);

      stall = true;
      const startedAt = Date.now();
      const result = await Promise.race([
        fetch(`${baseUrl}/api/v1/search/semantic`, {
          method: "POST",
          headers,
          body: JSON.stringify({ q: "offline sync engine", mode: "hybrid", limit: 5 }),
        }).then(async (res) => ({ status: res.status, body: (await res.text()).slice(0, 200) })),
        Bun.sleep(8_000).then(() => ({ status: 0, body: "TIMEOUT" })),
      ]);
      expect(Date.now() - startedAt).toBeLessThan(6_000);
      expect(result.status).toBe(200);
    } finally {
      await upstream.stop(true);
      restoreEnv("INKADE_ALLOW_PRIVATE_AI_ENDPOINTS", previousAllowPrivate);
      restoreEnv("INKADE_EMBEDDING_REQUEST_TIMEOUT_MS", previousTimeout);
    }
  });
});
