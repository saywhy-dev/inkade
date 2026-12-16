import { afterEach, describe, expect, test } from "bun:test";
import http from "node:http";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createServerLogger } from "../logger.ts";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";
import { extractUpstreamErrorMessage } from "./ai-provider-factory.ts";
import { embedTextsWithFallback, LocalEmbeddingProvider } from "./semantic/embedding-providers.ts";
import type { EmbeddingProvider } from "./semantic/types.ts";
import { redactSensitiveSecrets } from "../lib/redact-secrets.ts";

afterEach(cleanupAllTestServers);

const CANARY = "sk-CANARY-SECRET-DO-NOT-LEAK-98765";

describe("workspace AI key redaction", () => {
  test("extractUpstreamErrorMessage scrubs workspace keys reflected by the provider", () => {

    const err = Object.assign(new Error("provider failed"), {
      responseBody: JSON.stringify({
        error: { message: `Invalid API key. Received Authorization: Bearer ${CANARY}` },
      }),
    });
    expect(extractUpstreamErrorMessage(err, "fallback", [CANARY])).not.toContain(CANARY);
  });

  test("embedding fallback logs and connection probe redact reflected credentials", async () => {
    const logs: string[] = [];
    const logger = createServerLogger({
      level: "warn",
      destination: { write: (message: string) => logs.push(message) },
    });
    const failingProvider: EmbeddingProvider = {
      providerName: "openai",
      model: "mock-model",
      embed: () =>
        Promise.reject(
          Object.assign(new Error(`AI_APICallError: Bearer ${CANARY}`), {
            name: "AI_APICallError",
            responseBody: JSON.stringify({ error: { message: `Bearer ${CANARY}` } }),
          }),
        ),
    };

    const fallback = await embedTextsWithFallback({
      embedder: failingProvider,
      fallbackProvider: new LocalEmbeddingProvider(),
      texts: ["probe"],
      logger,
    });
    expect(fallback.provider).toBe("local");
    expect(logs.join("\n")).not.toContain(CANARY);

    const probeMessage = redactSensitiveSecrets(`reflected ${CANARY}`, [CANARY]);
    expect(probeMessage).not.toContain(CANARY);
  });

  test("HTTP JSON, SSE, briefing runs and audit logs never echo the key", async () => {
    const upstream = http.createServer((req, res) => {
      const auth = String(req.headers.authorization ?? "");
      res.writeHead(401, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: `Invalid API key. Received Authorization: ${auth} for ${req.url}` },
        }),
      );
    });
    upstream.listen(0, "127.0.0.1");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const upstreamAddress = upstream.address();
    const upstreamPort = typeof upstreamAddress === "object" && upstreamAddress ? upstreamAddress.port : 0;
    const previousAllowPrivate = process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    try {
      const { baseUrl } = await startTestServer({ enableBriefingScheduler: false });
      const headers = {
        "content-type": "application/json",
        "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      };
      const post = async (path: string, body: unknown): Promise<string> => {
        const res = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        return await res.text();
      };
      const endpoint = `http://127.0.0.1:${upstreamPort}/v1`;

      const settingsRes = await fetch(`${baseUrl}/api/v1/ai/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          enabled: true,
          provider: "openai",
          baseUrl: endpoint,
          model: "gpt-4o-mini",
          apiKey: CANARY,
          embeddingProvider: "openai",
          embeddingBaseUrl: endpoint,
          embeddingApiKey: CANARY,
          embeddingModel: "text-embedding-3-small",
        }),
      });
      expect(settingsRes.status).toBe(200);

      const embeddingBody = await post("/api/v1/ai/test-embedding", {
        embeddingProvider: "openai",
        embeddingBaseUrl: endpoint,
        embeddingApiKey: CANARY,
        embeddingModel: "text-embedding-3-small",
      });
      expect(embeddingBody).not.toContain(CANARY);
      expect(embeddingBody).toContain("[REDACTED]");

      const askBody = await post("/api/v1/ask", { question: "where are the secrets" });
      expect(askBody).not.toContain(CANARY);
      expect(askBody).toContain("UPSTREAM_ERROR");

      const jobBody = await post("/api/v1/briefings/jobs", {
        name: "redaction-regression",
        cronExpr: "0 9 * * *",
        promptTemplate: "Summarize today.",
        executionPath: "builtin_rag",
      });
      const jobId = (JSON.parse(jobBody) as { job?: { id?: string } }).job?.id;
      expect(jobId).toBeTruthy();
      await post(`/api/v1/briefings/jobs/${jobId}/run`, {});

      const runsBody = await fetch(`${baseUrl}/api/v1/briefings/runs?limit=5`, { headers }).then(
        (r) => r.text(),
      );
      expect(runsBody).not.toContain(CANARY);

      const auditBody = await fetch(`${baseUrl}/api/v1/admin/audit-logs?limit=50`, {
        headers,
      }).then((r) => r.text());
      expect(auditBody).not.toContain(CANARY);
    } finally {
      upstream.close();
      if (previousAllowPrivate === undefined) {
        delete process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
      } else {
        process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = previousAllowPrivate;
      }
    }
  });

  test("scrubs non-sk- custom gateway embedding keys in embedTextsWithFallback warnings", async () => {
    const gatewayKey = "gw_secret_99887766_custom_token";
    const lines: string[] = [];
    const logger = createServerLogger({
      level: "debug",
      destination: { write: (chunk: string) => lines.push(chunk) },
    });
    const fakeEmbedder: EmbeddingProvider = {
      providerName: "openai-compatible",
      model: "custom-embed",
      knownSecrets: [gatewayKey],
      embed: () => Promise.reject(new Error(`Invalid key: ${gatewayKey}`)),
    };

    const result = await embedTextsWithFallback({
      embedder: fakeEmbedder,
      fallbackProvider: new LocalEmbeddingProvider(),
      texts: ["hello"],
      logger,
    });

    expect(result.provider).toBe("local");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(gatewayKey);
    expect(lines.join("\n")).toContain("[REDACTED]");
  });
});
