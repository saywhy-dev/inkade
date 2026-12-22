import { describe, expect, test } from "bun:test";
import { RemoteWorkerClient, RemoteWorkerHttpError } from "./remote-worker-client.ts";
import { normalizeWorkerApiBaseUrl } from "./worker-api-url.ts";

const SECRET = "remote-worker-client-test-secret-0123456789abcdef";
const BASE_URL = "http://127.0.0.1:3456";

type FetchHandler = (
  input: string | URL | Request,
  init: RequestInit | undefined,
) => Response | Promise<Response>;

function describeFetchInput(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

/** A `typeof fetch` fake: Bun's global carries a `preconnect` static, so merge it in explicitly. */
function fakeFetch(handler: FetchHandler): typeof fetch {
  return Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => await handler(input, init),
    { preconnect: fetch.preconnect },
  );
}

function createClient(fetchFn: typeof fetch): RemoteWorkerClient {
  return new RemoteWorkerClient({
    baseUrl: BASE_URL,
    secret: SECRET,
    workerId: "worker-client-test",
    fetchFn,
  });
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the promise to reject");
}

function claimOnce(client: RemoteWorkerClient): Promise<unknown> {
  return client.claim({ kinds: ["blob_extract_pdf"], maxJobs: 1, leaseMs: 10_000, waitMs: 0 });
}

describe("RemoteWorkerClient request hardening", () => {
  for (const status of [302, 307] as const) {
    test(`a ${status} redirect is refused without a second request or a leaked location`, async () => {
      const calls: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
      const fetchFn = fakeFetch((input, init) => {
        calls.push({ url: describeFetchInput(input), init });
        return new Response(null, {
          status,
          headers: { location: "https://attacker.example/collect" },
        });
      });

      const err = await captureError(claimOnce(createClient(fetchFn)));
      expect(err).toBeInstanceOf(RemoteWorkerHttpError);
      const httpError = err as RemoteWorkerHttpError;
      expect(httpError.status).toBe(status);
      expect(httpError.code).toBe("UNEXPECTED_REDIRECT");
      expect(httpError.message).not.toContain("attacker.example");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.init?.redirect).toBe("manual");
    });
  }

  test("an error body is bounded to 4 KiB, redacted, and cancelled when it overshoots", async () => {
    let cancelled = false;
    const chunk = new TextEncoder().encode(`${SECRET} `.repeat(2_048));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchFn = fakeFetch(() => new Response(body, { status: 502 }));

    const err = await captureError(claimOnce(createClient(fetchFn)));
    expect(err).toBeInstanceOf(RemoteWorkerHttpError);
    const httpError = err as RemoteWorkerHttpError;
    expect(httpError.status).toBe(502);
    expect(httpError.message).toContain("failed with 502");
    expect(httpError.message).not.toContain(SECRET);
    expect(httpError.message.length).toBeLessThanOrEqual(400);
    expect(cancelled).toBe(true);
  });

  test("a declared oversized error body is cancelled before a single byte is read", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("small chunk"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchFn = fakeFetch(
      () =>
        new Response(body, {
          status: 500,
          headers: { "content-length": String(64 * 1024 * 1024) },
        }),
    );

    const err = await captureError(claimOnce(createClient(fetchFn)));
    expect(err).toBeInstanceOf(RemoteWorkerHttpError);
    expect((err as RemoteWorkerHttpError).message).toContain("failed with 500");
    expect(cancelled).toBe(true);
  });

  test("a small error body keeps its status text and never echoes the worker secret", async () => {
    const fetchFn = fakeFetch(() => new Response(`rejected bearer ${SECRET}`, { status: 401 }));

    const err = await captureError(claimOnce(createClient(fetchFn)));
    expect(err).toBeInstanceOf(RemoteWorkerHttpError);
    const httpError = err as RemoteWorkerHttpError;
    expect(httpError.status).toBe(401);
    expect(httpError.message).toContain("failed with 401");
    expect(httpError.message).toContain("[REDACTED]");
    expect(httpError.message).not.toContain(SECRET);
  });

  test("a claim payload above 1 MiB is rejected by the bounded JSON read", async () => {
    const fetchFn = fakeFetch(
      () => new Response(`["${"x".repeat(2 * 1024 * 1024)}"]`, { status: 200 }),
    );

    const err = await captureError(claimOnce(createClient(fetchFn)));
    expect(err).not.toBeInstanceOf(RemoteWorkerHttpError);
    expect((err as Error).message).toContain("1048576-byte budget");
  });

  test("base URLs with credentials, query strings or fragments are rejected at construction", () => {
    const rejected = [
      "http://user:pass@127.0.0.1:3456",
      "http://user@127.0.0.1:3456",
      "http://127.0.0.1:3456/?token=leak",
      "http://127.0.0.1:3456/#fragment",
      "ftp://127.0.0.1:3456",
    ];
    for (const baseUrl of rejected) {
      expect(() => new RemoteWorkerClient({ baseUrl, secret: SECRET, workerId: "w" })).toThrow(
        /INKADE_API_BASE_URL/,
      );
    }
    expect(normalizeWorkerApiBaseUrl(" http://127.0.0.1:3456/ ")).toBe("http://127.0.0.1:3456");
  });

  test("a credential-bearing base URL never echoes the password in its error", () => {
    let message = "";
    try {
      new RemoteWorkerClient({
        baseUrl: "http://deploy:hunter2@127.0.0.1:3456",
        secret: SECRET,
        workerId: "w",
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("must not embed credentials");
    expect(message).not.toContain("hunter2");
  });
});
