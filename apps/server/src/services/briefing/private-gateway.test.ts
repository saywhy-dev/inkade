import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { cleanupAllTestServers, startTestServer } from "../../test/harness.ts";

afterEach(cleanupAllTestServers);

describe("briefing private AI gateway policy", () => {
  test("honours an operator-allowlisted loopback gateway", async () => {
    let upstreamRequests = 0;
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        upstreamRequests += 1;
        if (!req.url.endsWith("/chat/completions")) {
          return Response.json({ error: "unexpected path" }, { status: 404 });
        }
        await req.text();
        return Response.json({
          id: "chatcmpl-briefing-test",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "mock-model",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Operator-allowlisted gateway reached." },
              finish_reason: "stop",
            },
          ],
        });
      },
    });
    const previousAllowPrivate = process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";

    try {
      const { baseUrl } = await startTestServer({
        prefix: "inkade-briefing-private-gateway-test-",
        enableBriefingScheduler: false,
      });
      const headers = {
        "content-type": "application/json",
        "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      };
      const settingsRes = await fetch(`${baseUrl}/api/v1/ai/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          enabled: true,
          provider: "custom",
          baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
          model: "mock-model",
          apiKey: "test-key",
        }),
      });
      expect(settingsRes.status).toBe(200);

      const jobRes = await fetch(`${baseUrl}/api/v1/briefings/jobs`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Private gateway briefing",
          cronExpr: "0 7 * * *",
          timezone: "UTC",
          promptTemplate: "Summarize the week.",
          executionPath: "builtin_rag",
        }),
      });
      expect(jobRes.status).toBe(201);
      const jobBody = (await jobRes.json()) as { job?: { id?: string } };
      const jobId = jobBody.job?.id;
      expect(jobId).toBeTruthy();

      const runRes = await fetch(`${baseUrl}/api/v1/briefings/jobs/${jobId}/run`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(runRes.status).toBe(200);
      const runBody = (await runRes.json()) as {
        run?: { status?: string; errorMessage?: string | null };
      };
      expect(upstreamRequests).toBeGreaterThan(0);
      expect(runBody.run?.status).not.toBe("failed");
      expect(runBody.run?.errorMessage ?? "").not.toMatch(/private or reserved network range/i);
    } finally {
      await upstream.stop(true);
      if (previousAllowPrivate === undefined) {
        delete process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
      } else {
        process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = previousAllowPrivate;
      }
    }
  });
});
