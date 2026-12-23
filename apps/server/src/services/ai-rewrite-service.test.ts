import { afterEach, describe, expect, test } from "bun:test";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";

afterEach(cleanupAllTestServers);

function createSseResponse(text: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`),
      );
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("AiRewriteService explicit rewrite/lookup contract", () => {
  test("uses explicit mode=lookup for read-only prompt and ignores the retired magic prefix", async () => {
    const { baseUrl, instance } = await startTestServer();
    const observedBodies: Array<Record<string, unknown>> = [];
    instance.services.aiRewrite.setTestTransport({
      resolveDns: () => Promise.resolve(["93.184.216.34"]),
      fetchFn: (_input, init) => {
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        observedBodies.push(body);
        return Promise.resolve(createSseResponse("ok"));
      },
    });

    const adminSdk = createInkadeClient({ baseUrl });
    await adminSdk.ai.updateSettings({
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-secret-1234",
    });

    expect(
      await adminSdk.ai.rewriteStream({
        mode: "lookup",
        action: "custom",
        prompt: "Explain the term",
        selectedText: "term",
      }),
    ).toBe("ok");
    const lookupMessages = JSON.stringify(observedBodies[0]?.messages ?? []);
    expect(lookupMessages).toContain("read-only inline lookup");
    expect(lookupMessages).toContain("Explain the term");
    expect(lookupMessages).not.toContain("[INKADE_LOOKUP_READ_ONLY]");

    expect(
      await adminSdk.ai.rewriteStream({
        action: "polish",
        selectedText: "draft",
      }),
    ).toBe("ok");
    const defaultRewriteMessages = JSON.stringify(observedBodies[1]?.messages ?? []);
    expect(defaultRewriteMessages).toContain("embedded writing and editing assistant");
    expect(defaultRewriteMessages).not.toContain("read-only inline lookup");

    expect(
      await adminSdk.ai.rewriteStream({
        action: "custom",
        prompt: "[INKADE_LOOKUP_READ_ONLY] Explain the term",
        selectedText: "term",
      }),
    ).toBe("ok");
    const retiredPrefixMessages = JSON.stringify(observedBodies[2]?.messages ?? []);
    expect(retiredPrefixMessages).toContain("embedded writing and editing assistant");
    expect(retiredPrefixMessages).not.toContain("read-only inline lookup");
  });
});
