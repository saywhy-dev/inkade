import { describe, expect, test } from "bun:test";
import { AI_PROVIDER_REGISTRY } from "./clipper-catalog.ts";

describe("@inkade/clipper BYOK provider request shapes", () => {
  test("S11-F14: Anthropic BYOK calls carry the direct-browser opt-in header", () => {
    const req = AI_PROVIDER_REGISTRY.anthropic.buildRequest({
      baseUrl: "https://api.anthropic.com",
      model: "claude-3-5-haiku-latest",
      apiKey: "sk-ant",
      systemText: "sys",
      userText: "usr",
    });
    const headers = req.init.headers as Record<string, string>;
    // Without this header the CORS preflight is rejected and "Test connection" always fails.
    expect(headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(headers["x-api-key"]).toBe("sk-ant");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });
});
