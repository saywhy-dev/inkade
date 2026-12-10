import { describe, expect, test } from "bun:test";
import { redactErrorForLogging, redactSensitiveSecrets } from "./redact-secrets.ts";

const CANARY = "sk-CANARY-SECRET-DO-NOT-LEAK-98765";

describe("redactSensitiveSecrets", () => {
  test("scrubs exact workspace keys and reflected bearer credentials", () => {
    const message = `401 Invalid API key. Received Authorization: Bearer ${CANARY} for /v1/chat`;
    const redacted = redactSensitiveSecrets(message, [CANARY]);
    expect(redacted).not.toContain(CANARY);
    expect(redacted).not.toMatch(/Bearer\s+\S+/);
    expect(redacted).toContain("Invalid API key");
  });

  test("scrubs provider key shapes and key=value forms without known secrets", () => {
    for (const text of [
      `upstream rejected ${CANARY}`,
      "ink_workspaceSecret_12345678",
      "x-api-key: abcDEF123456789",
      "api_key=anotherSecret123456",
    ]) {
      expect(redactSensitiveSecrets(text)).not.toMatch(/sk-[A-Za-z0-9_-]{8,}|ink_[A-Za-z0-9_-]{8,}|abcDEF123456789|anotherSecret123456/);
    }
  });

  test("redactErrorForLogging drops AI SDK response bodies and scrubs stack traces", () => {
    const err = Object.assign(new Error(`AI_APICallError: ${CANARY}`), {
      name: "AI_APICallError",
      statusCode: 401,
      responseBody: JSON.stringify({ error: { message: `Bearer ${CANARY}` } }),
      data: { error: { message: `Bearer ${CANARY}` } },
    });
    const safe = redactErrorForLogging(err, [CANARY]);
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain(CANARY);
    expect(safe.statusCode).toBe(401);
    expect(safe).not.toHaveProperty("data");
    expect(safe.responseBody).toContain("[REDACTED]");
  });
});
