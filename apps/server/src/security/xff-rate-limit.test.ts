import { describe, expect, test } from "bun:test";
import { startTestServer } from "../test/harness.ts";

async function signIn(baseUrl: string, forwardedFor: string): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": forwardedFor,
    },
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }),
  });
}

describe("auth rate limit proxy trust", () => {
  const previousMax = process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS;
  const previousDisabled = process.env.INKADE_RATE_LIMIT_DISABLED;

  function useEnv(): () => void {
    process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS = "2";
    delete process.env.INKADE_RATE_LIMIT_DISABLED;
    return () => {
      if (previousMax === undefined) delete process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS;
      else process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS = previousMax;
      if (previousDisabled === undefined) delete process.env.INKADE_RATE_LIMIT_DISABLED;
      else process.env.INKADE_RATE_LIMIT_DISABLED = previousDisabled;
    };
  }

  test("forged X-Forwarded-For values share the real peer bucket and are throttled", async () => {
    const restore = useEnv();
    try {
      const harness = await startTestServer({ localAutoAuth: false });
      const baseUrl = harness.baseUrl;
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 5; i += 1) {
          statuses.push((await signIn(baseUrl, `203.0.113.${i + 1}`)).status);
        }
        expect(statuses.slice(0, 2).every((status) => status !== 429)).toBe(true);
        expect(statuses.slice(2).every((status) => status === 429)).toBe(true);
      } finally {
        await harness.cleanup();
      }
    } finally {
      restore();
    }
  });

  test("rotating the client-supplied XFF prefix cannot bypass the credential limiter (trustProxy=true)", async () => {
    const restore = useEnv();
    try {
      const harness = await startTestServer({
        localAutoAuth: false,
        trustProxy: true,
      });
      const baseUrl = harness.baseUrl;
      try {
        // An append-mode proxy keeps the client-supplied left-most entry untouched and appends the
        // real peer address. Rotating the prefix must not mint a fresh bucket.
        const statuses: number[] = [];
        for (let i = 0; i < 5; i += 1) {
          statuses.push((await signIn(baseUrl, `198.51.100.${i + 1}, 203.0.113.200`)).status);
        }
        expect(statuses.slice(0, 2).every((status) => status !== 429)).toBe(true);
        expect(statuses.slice(2).every((status) => status === 429)).toBe(true);
      } finally {
        await harness.cleanup();
      }
    } finally {
      restore();
    }
  });

  test("explicit trustProxy=true buckets distinct forwarded client IPs separately", async () => {
    const restore = useEnv();
    try {
      const harness = await startTestServer({
        localAutoAuth: false,
        trustProxy: true,
      });
      const baseUrl = harness.baseUrl;
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 5; i += 1) {
          statuses.push((await signIn(baseUrl, `198.51.100.${i + 1}`)).status);
        }
        expect(statuses.every((status) => status !== 429)).toBe(true);
      } finally {
        await harness.cleanup();
      }
    } finally {
      restore();
    }
  });
});
