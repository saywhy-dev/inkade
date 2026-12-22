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

  test("scrubs URL-encoded secrets and AWS SigV4 query/header fields", () => {
    const secret = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";
    const encodedSecret = encodeURIComponent(secret);
    const text =
      `X-Amz-Credential=AKIA_TEST_KEY%2F20261222&X-Amz-Signature=deadbeef0123456789abcdef` +
      `&X-Amz-Security-Token=token123&encoded=${encodedSecret}` +
      ` Signature=deadbeef0123456789abcdef` +
      ` Authorization: AWS4-HMAC-SHA256 Credential=AKIA/20261222/auto/s3/aws4_request`;
    const redacted = redactSensitiveSecrets(text, [secret]);
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain(encodedSecret);
    expect(redacted).not.toContain("deadbeef0123456789abcdef");
    expect(redacted).not.toContain("token123");
    expect(redacted).not.toContain("AWS4-HMAC-SHA256");
    expect(redacted).toContain("[REDACTED]");
    expect(redactSensitiveSecrets(`token=${encodeURIComponent("a b+c")}`, ["a b+c"])).not.toContain(
      encodeURIComponent("a b+c"),
    );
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
