import { describe, expect, test } from "bun:test";
import { InkadeApiError, isInkadeApiError } from "./errors.ts";
import { buildQuery, InkadeHttpTransport, type FetchLike } from "./http-transport.ts";
import { apiErrorResponse, jsonResponse } from "./test-helpers.ts";

describe("packages/sdk http-transport", () => {
  test("buildQuery preserves false and 0 while omitting undefined entries", () => {
    expect(buildQuery({})).toBe("");
    expect(buildQuery({ a: undefined, b: undefined })).toBe("");
    expect(
      buildQuery({
        includeArchived: false,
        offset: 0,
        limit: 20,
        tag: "ai",
        ignored: undefined,
      }),
    ).toBe("?includeArchived=false&offset=0&limit=20&tag=ai");
  });

  test("strips trailing slashes from baseUrl and exposes normalized connection config", async () => {
    const requestedUrls: string[] = [];
    const fetchFn: FetchLike = (input) => {
      requestedUrls.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311///",
      token: "tok_default",
      credentials: "include",
      fetch: fetchFn,
    });

    const cfg = transport.getConnectionConfig();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4311");
    expect(cfg.token).toBe("tok_default");
    expect(cfg.credentials).toBe("include");

    await transport.requestJson("/api/v1/health");
    expect(requestedUrls).toEqual(["http://127.0.0.1:4311/api/v1/health"]);
  });

  test("preserves explicit Authorization header without overwriting it with default token", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const seenCredentials: Array<RequestCredentials | undefined> = [];
    const fetchFn: FetchLike = (_input, init) => {
      seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
      seenCredentials.push(init?.credentials);
      return Promise.resolve(jsonResponse({ ok: true }));
    };

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_default",
      credentials: "include",
      fetch: fetchFn,
    });

    await transport.requestJson("/api/v1/default-auth");
    await transport.requestJson("/api/v1/custom-auth", {
      headers: { Authorization: "Bearer tok_override" },
      credentials: "omit",
    });

    expect(seenHeaders[0]?.authorization).toBe("Bearer tok_default");
    expect(seenCredentials[0]).toBe("include");
    expect(seenHeaders[1]?.authorization).toBe("Bearer tok_override");
    expect(seenCredentials[1]).toBe("omit");
  });

  test("omits content-type for FormData bodies while defaulting JSON bodies to application/json", async () => {
    const seenContentTypes: Array<string | null> = [];
    const fetchFn: FetchLike = (_input, init) => {
      seenContentTypes.push(new Headers(init?.headers).get("content-type"));
      return Promise.resolve(jsonResponse({ uploaded: true }));
    };

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      fetch: fetchFn,
    });

    const form = new FormData();
    form.append("file", new Blob(["hello"], { type: "text/plain" }), "note.txt");

    await transport.requestJson("/api/v1/attachments", { method: "POST", body: form });
    await transport.requestJson("/api/v1/documents", {
      method: "POST",
      body: JSON.stringify({ title: "Hello" }),
    });
    await transport.requestJson("/api/v1/raw", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "plain",
    });

    expect(seenContentTypes).toEqual([null, "application/json", "text/plain"]);
  });

  test("converts structured JSON, flat message JSON, and plain-text HTTP errors to InkadeApiError", async () => {
    const cases = [
      {
        response: () =>
          apiErrorResponse(409, "VERSION_CONFLICT", "Document version mismatch", { expected: 2 }),
        status: 409,
        code: "VERSION_CONFLICT",
        message: "Document version mismatch",
        details: { expected: 2 },
      },
      {
        response: () => jsonResponse({ message: "Rate limit hit" }, 429),
        status: 429,
        code: "HTTP_ERROR",
        message: "Rate limit hit",
        details: undefined,
      },
      {
        response: () =>
          new Response("Upstream gateway error", {
            status: 502,
            headers: { "content-type": "text/plain" },
          }),
        status: 502,
        code: "HTTP_ERROR",
        message: "Request failed with status 502",
        details: undefined,
      },
    ];

    for (const entry of cases) {
      const transport = new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () => Promise.resolve(entry.response()),
      });

      let caught: unknown;
      try {
        await transport.requestRaw("/api/v1/test");
      } catch (err) {
        caught = err;
      }

      expect(isInkadeApiError(caught)).toBe(true);
      expect(caught).toBeInstanceOf(InkadeApiError);
      const apiErr = caught as InkadeApiError;
      expect(apiErr.status).toBe(entry.status);
      expect(apiErr.code).toBe(entry.code);
      expect(apiErr.message).toBe(entry.message);
      expect(apiErr.details).toEqual(entry.details);
    }
  });
});
