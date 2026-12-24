import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp, type InkadeAppInstance } from "../app.ts";
import { sha256Hex } from "../auth/tokens.ts";
import { createServerLogger } from "../logger.ts";
import { readRequestBytesWithLimit } from "../routes/http-body-limit.ts";
import { AttachmentService } from "../services/attachment-service.ts";
import { contentAddressedStorageKey } from "../services/blob-workspace-lock.ts";
import { createLocalBlobObjectStore } from "../services/blob/object-store.ts";
import type { Principal } from "../types.ts";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  startTestServer,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

const PROD_SECRET = "w1-strong-random-secret-0123456789abcdef";

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function cookieJarFrom(res: Response): string {
  const raw =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") ?? ""];
  return raw
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter((entry) => entry.length > 0)
    .join("; ");
}

describe("W1 S06-01: cookie-authenticated mutations reject cross-site origins", () => {
  test("a same-site sibling origin cannot trash a document, while same-origin, Bearer and sidecar paths still work", async () => {
    const appOrigin = "https://notes.example.com";
    const { instance } = await createTestApp({
      prefix: "inkade-w1-csrf-",
      inMemory: true,
      localAutoAuth: false,
      appOrigin,
      baseURL: appOrigin,
      sandboxOrigin: "https://{id}.inkade-sandbox.test",
    });
    const base = appOrigin;

    const setupRes = await instance.app.request(`${base}/api/v1/bootstrap/setup`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({
        name: "Owner",
        email: "owner@notes.example.com",
        password: "w1-csrf-password-123",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = cookieJarFrom(setupRes);
    expect(cookie.length).toBeGreaterThan(0);

    const createdRes = await instance.app.request(`${base}/api/v1/documents`, {
      method: "POST",
      headers: { cookie, origin: base, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "CSRF Target",
        contentMarkdown: "# target",
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { readonly document: { readonly id: string } };

    // Attack: the browser sends the host-only session cookie because the sibling origin is same-site.
    const attackRes = await instance.app.request(
      `${base}/api/v1/documents/${created.document.id}/trash`,
      {
        method: "POST",
        headers: {
          cookie,
          origin: "https://blog.example.com",
          "sec-fetch-site": "same-site",
          "content-type": "application/x-www-form-urlencoded",
        },
      },
    );
    expect(attackRes.status).toBe(403);
    const attackBody = (await attackRes.json()) as { readonly error: { readonly code: string } };
    expect(attackBody.error.code).toBe("FORBIDDEN");

    const afterRes = await instance.app.request(`${base}/api/v1/documents/${created.document.id}`, {
      headers: { cookie },
    });
    expect(afterRes.status).toBe(200);
    const after = (await afterRes.json()) as { readonly document: { readonly trashedAt: string | null } };
    expect(after.document.trashedAt).toBeNull();

    // Same-origin cookie mutations still work.
    const sameOriginTrash = await instance.app.request(
      `${base}/api/v1/documents/${created.document.id}/trash`,
      { method: "POST", headers: { cookie, origin: base, "sec-fetch-site": "same-origin" } },
    );
    expect(sameOriginTrash.status).toBe(200);

    // Bearer-token clients (native shells, MCP) are not cookie-authenticated and keep working.
    const tokenRes = await instance.app.request(`${base}/api/v1/tokens`, {
      method: "POST",
      headers: { cookie, origin: base, "content-type": "application/json" },
      body: JSON.stringify({
        name: "native-bearer",
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.inbox],
          includeDescendants: true,
          denyHardDelete: true,
        },
      }),
    });
    expect(tokenRes.status).toBe(201);
    const { rawToken } = (await tokenRes.json()) as { readonly rawToken: string };
    const bearerRes = await instance.app.request(`${base}/api/v1/documents`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawToken}`,
        origin: "https://blog.example.com",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Bearer Cross Origin",
        contentMarkdown: "# bearer",
      }),
    });
    expect(bearerRes.status).toBe(201);
  });

  test("tauri://localhost and a valid sidecar secret keep their mutations unblocked", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1-csrf-native-",
      inMemory: true,
      localAutoAuth: true,
    });

    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Native Shell Target",
      contentMarkdown: "# native",
    });

    const tauriRes = await instance.app.request(
      `http://127.0.0.1/api/v1/documents/${doc.id}/trash`,
      {
        method: "POST",
        headers: { cookie: "__Host-inkade.session_token=local", origin: "tauri://localhost" },
      },
    );
    expect(tauriRes.status).toBe(200);

    // Desktop sidecar clients authenticate with a shared secret, not a browser cookie.
    const sidecarSecret = "w1-sidecar-secret-0123456789";
    const { instance: sidecarInstance } = await createTestApp({
      prefix: "inkade-w1-csrf-sidecar-",
      inMemory: true,
      localAutoAuth: true,
      sidecarSecret,
    });
    const sidecarDoc = await sidecarInstance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Sidecar Target",
      contentMarkdown: "# sidecar",
    });
    const sidecarRes = await sidecarInstance.app.request(
      `http://127.0.0.1/api/v1/documents/${sidecarDoc.id}/trash`,
      {
        method: "POST",
        headers: {
          cookie: "__Host-inkade.session_token=local",
          origin: "https://blog.example.com",
          "x-inkade-sidecar-secret": sidecarSecret,
        },
      },
    );
    expect(sidecarRes.status).toBe(200);
  });

  test("Sec-Fetch-Site cross-site without Origin is rejected for cookie sessions", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1-csrf-secfetch-",
      inMemory: true,
      localAutoAuth: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "SecFetch Target",
      contentMarkdown: "# secfetch",
    });
    const res = await instance.app.request(`http://127.0.0.1/api/v1/documents/${doc.id}/trash`, {
      method: "POST",
      headers: { cookie: "__Host-inkade.session_token=local", "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { readonly error: { readonly code: string } };
    expect(body.error.code).toBe("FORBIDDEN");
  });
});

describe("W1 S06-10: malformed bodies are client errors and 500s never leak internals", () => {
  test("a malformed multipart upload returns 400 VALIDATION_ERROR", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1-multipart-",
      inMemory: true,
      localAutoAuth: true,
    });
    const res = await instance.app.request("http://127.0.0.1/api/v1/attachments", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=----inkade-broken" },
      body: "this is not a valid multipart body",
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { readonly error: { readonly code: string; readonly message: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
    // A fixed client-facing message, never parser internals.
    expect(body.error.message).toBe("Malformed multipart/form-data request body");
  });
});

describe("W1 S06-05: production local auto-auth requires a loopback bind", () => {
  const tempDirs: string[] = [];
  const instances: InkadeAppInstance[] = [];

  afterEach(() => {
    for (const instance of instances.splice(0).reverse()) {
      instance.close();
    }
    for (const dir of tempDirs.splice(0).reverse()) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const start = (): InkadeAppInstance => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-w1-autoauth-"));
    tempDirs.push(dir);
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: true,
      authSecret: PROD_SECRET,
    });
    instances.push(instance);
    return instance;
  };

  test("refuses to start in production when bound to a non-loopback host", () => {
    expect(() =>
      withEnv(
        {
          NODE_ENV: "production",
          HOST: "0.0.0.0",
          INKADE_ALLOW_REMOTE_LOCAL_AUTO_AUTH: undefined,
        },
        () => start(),
      ),
    ).toThrow(/INKADE_LOCAL_AUTO_AUTH/);
  });

  test("starts on loopback or with an explicit opt-in", () => {
    expect(
      withEnv(
        {
          NODE_ENV: "production",
          HOST: "127.0.0.1",
          INKADE_ALLOW_REMOTE_LOCAL_AUTO_AUTH: undefined,
        },
        () => {
          const instance = start();
          return instance !== null;
        },
      ),
    ).toBe(true);

    expect(
      withEnv(
        {
          NODE_ENV: "production",
          HOST: "0.0.0.0",
          INKADE_ALLOW_REMOTE_LOCAL_AUTO_AUTH: "true",
        },
        () => {
          const instance = start();
          return instance !== null;
        },
      ),
    ).toBe(true);
  });
});

describe("W1 S06-06: webhook ingest authenticates before reading and caps body bytes", () => {
  test("an invalid webhook token is rejected before a huge body is buffered", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1-webhook-",
      inMemory: true,
      localAutoAuth: true,
    });

    const hugeBody = "x".repeat(2 * 1024 * 1024);
    const res = await instance.app.request("http://127.0.0.1/api/v1/ingest/ink_whk_bogus_token", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: hugeBody,
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { readonly error: { readonly code: string } };
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  test("a streamed chunked body past the limit is cut off with 413 PAYLOAD_TOO_LARGE", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1-webhook-cap-",
      inMemory: true,
      localAutoAuth: true,
    });
    const owner = makeOwnerPrincipal();
    const created = await instance.services.ingest.createWebhook(owner, { name: "w1 webhook" });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode("y".repeat(64 * 1024));
        for (let i = 0; i < 24; i += 1) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    const res = await instance.app.request(`http://127.0.0.1${created.ingestPath}`, {
      method: "POST",
      body: stream,
      // @ts-expect-error Bun accepts duplex streaming bodies for Request-like calls.
      duplex: "half",
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { readonly error: { readonly code: string; readonly message: string } };
    expect(body.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(body.error.message).toContain("exceeds maximum");
  });

  test("readRequestBytesWithLimit streams with a hard cap and no Content-Length", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("abcdef"));
        controller.enqueue(new TextEncoder().encode("ghij"));
        controller.close();
      },
    });
    const request = new Request("http://127.0.0.1/upload", {
      method: "POST",
      body: stream,
      // @ts-expect-error Bun-specific streaming request option.
      duplex: "half",
    });
    const withinBudget = await readRequestBytesWithLimit(request, 10);
    expect(new TextDecoder().decode(withinBudget)).toBe("abcdefghij");

    const secondStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("abcdef"));
        controller.enqueue(new TextEncoder().encode("ghij"));
        controller.close();
      },
    });
    const secondRequest = new Request("http://127.0.0.1/upload", {
      method: "POST",
      body: secondStream,
      // @ts-expect-error Bun-specific streaming request option.
      duplex: "half",
    });
    let capError: unknown = null;
    try {
      await readRequestBytesWithLimit(secondRequest, 9);
    } catch (err) {
      capError = err;
    }
    expect(capError instanceof Error ? capError.message : String(capError)).toContain(
      "exceeds maximum",
    );

    // A stalled oversized stream must abort within the bounded drain window instead of hanging.
    let stalledCancelled = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(12).fill(65));
      },
      cancel() {
        stalledCancelled = true;
      },
    });
    const startedAt = Date.now();
    let stalledError: unknown = null;
    try {
      await readRequestBytesWithLimit(
        new Request("http://127.0.0.1/upload", {
          method: "POST",
          body: stalledStream,
          // @ts-expect-error Bun-specific streaming request option.
          duplex: "half",
        }),
        8,
      );
    } catch (err) {
      stalledError = err;
    }
    expect(stalledError instanceof Error ? stalledError.message : String(stalledError)).toContain(
      "exceeds maximum",
    );
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(stalledCancelled).toBe(true);
  });

  test("oversized chunked webhook rejections close connection and never poison subsequent HTTP requests", async () => {
    const running = await startTestServer({
      prefix: "inkade-chunked-framing-",
      localAutoAuth: false,
    });
    try {
      const owner = makeOwnerPrincipal();
      const wh = await running.instance.services.ingest.createWebhook(owner, {
        name: "Chunked Framing Guard",
        targetSpaceId: DEFAULT_SPACE_IDS.inbox,
        defaultKind: "clip",
      });

      for (let i = 0; i < 60; i += 1) {
        const chunked = new ReadableStream<Uint8Array>({
          start(controller) {
            const chunk = new Uint8Array(256 * 1024).fill(66);
            for (let k = 0; k < 5; k += 1) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        });
        const oversized = await fetch(`${running.baseUrl}/api/v1/ingest/${wh.rawToken}`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: chunked,
        });
        expect(oversized.status).toBe(413);
        expect(oversized.headers.get("connection")?.toLowerCase()).toBe("close");
        const errPayload = (await oversized.json()) as {
          readonly error: { readonly details?: Record<string, unknown> };
        };
        expect(errPayload.error.details).toEqual({ maxBytes: 1024 * 1024 });

        const audioBody = JSON.stringify({
          filename: "memo.webm",
          mimeType: "audio/webm",
          contentBase64: Buffer.from("fake").toString("base64"),
        });
        const postAudio = () =>
          fetch(`${running.baseUrl}/api/v1/ingest/audio`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: audioBody,
          });
        let nextReq: Response;
        try {
          nextReq = await postAudio();
        } catch (err) {
          // Bun's fetch pool can race a just-closed keep-alive socket once; reconnect retry must succeed.
          const code = (err as { readonly code?: string }).code;
          if (code !== "ECONNRESET") throw err;
          nextReq = await postAudio();
        }
        expect(nextReq.status).toBe(401);
      }
    } finally {
      await running.cleanup();
    }
  });
});

describe("W1 S06-08: access logs redact secret path segments", () => {
  test("sandbox tickets, share/invitation/ingest tokens and clip lookup URLs never reach the log", () => {
    const chunks: string[] = [];
    const sink = {
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
    };
    const logger = createServerLogger({ level: "info", destination: sink });
    logger.info({ path: "/sandbox/etk_secret_ticket_value" }, "http request");
    logger.info({ path: "/api/v1/public/shares/shr_secret_share_token" }, "http request");
    logger.info({ path: "/api/v1/invitations/inv_secret_invite_token" }, "http request");
    logger.info({ path: "/api/v1/ingest/ink_whk_secret_webhook" }, "http request");
    logger.info(
      { path: "/api/v1/clips/lookup?url=https://internal.example/private" },
      "http request",
    );

    const logged = chunks.join("");
    for (const secret of [
      "etk_secret_ticket_value",
      "shr_secret_share_token",
      "inv_secret_invite_token",
      "ink_whk_secret_webhook",
      "https://internal.example/private",
    ]) {
      expect(logged).not.toContain(secret);
    }
    expect(logged).toContain("[REDACTED]");
    // Non-secret routes keep their diagnostic path.
    logger.info({ path: "/api/v1/ingest/audio" }, "http request");
    expect(chunks.join("")).toContain("/api/v1/ingest/audio");
  });
});

describe("W1 S07-P1-5 / S06-07: attachment downloads are bounded, streamed and size-capped", () => {
  test("a random 404 reads at most a bounded number of document bodies", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-w1-attach-404-",
      inMemory: true,
      localAutoAuth: true,
    });
    const owner = makeOwnerPrincipal();
    for (let i = 0; i < 40; i += 1) {
      await instance.services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: `Doc ${i}`,
        contentMarkdown: `# Doc ${i}\n\n${"body ".repeat(200)}`,
      });
    }

    let fullBodyReads = 0;
    const repo = instance.kernel.proseTree;
    const originalGet = repo.getDocumentById.bind(repo);
    repo.getDocumentById = async (...args) => {
      fullBodyReads += 1;
      return originalGet(...args);
    };

    try {
      const res = await instance.app.request(
        "http://127.0.0.1/api/v1/attachments/att_ZZ0123456789ABCDEFGH/download",
      );
      expect(res.status).toBe(404);
      expect(fullBodyReads).toBeLessThanOrEqual(20);
    } finally {
      repo.getDocumentById = originalGet;
    }
  });

  test("downloads stream with Accept-Ranges, honour Range/206 and reject oversized uploads", async () => {
    const { instance, dataDir } = await createTestApp({
      prefix: "inkade-w1-attach-range-",
      inMemory: true,
      localAutoAuth: true,
    });
    const owner: Principal = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Range Doc",
      contentMarkdown: "# range",
    });
    const payload = new TextEncoder().encode("0123456789abcdefghijklmnopqrstuvwxyz");
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      bindTarget: { entityType: "document", entityId: doc.id },
      filename: "range.txt",
      mimeType: "text/plain",
      bytes: payload,
    });

    const fullRes = await instance.app.request(
      `http://127.0.0.1/api/v1/attachments/${uploaded.attachment.id}/download`,
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
    expect(fullRes.headers.get("content-length")).toBe(String(payload.byteLength));
    expect(new Uint8Array(await fullRes.arrayBuffer())).toEqual(payload);

    const rangeRes = await instance.app.request(
      `http://127.0.0.1/api/v1/attachments/${uploaded.attachment.id}/download`,
      { headers: { range: "bytes=10-19" } },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 10-19/${payload.byteLength}`);
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(new TextDecoder().decode(new Uint8Array(await rangeRes.arrayBuffer()))).toBe(
      "abcdefghij",
    );

    const unsatisfiableRes = await instance.app.request(
      `http://127.0.0.1/api/v1/attachments/${uploaded.attachment.id}/download`,
      { headers: { range: "bytes=999-1000" } },
    );
    expect(unsatisfiableRes.status).toBe(416);
    expect(unsatisfiableRes.headers.get("content-range")).toBe(
      `bytes */${payload.byteLength}`,
    );
    expect(unsatisfiableRes.headers.get("accept-ranges")).toBe("bytes");

    const cappedAttachmentService = new AttachmentService({
      kernel: instance.kernel,
      blobStorageDir: dataDir,
      maxAttachmentBytes: 8,
    });
    let overflowError: unknown = null;
    try {
      await cappedAttachmentService.uploadAttachment(owner, {
        bindTarget: { entityType: "document", entityId: doc.id },
        filename: "too-big.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array(16),
      });
    } catch (err) {
      overflowError = err;
    }
    expect(overflowError).toBeInstanceOf(Error);
    expect(overflowError instanceof Error ? overflowError.message : "").toMatch(
      /exceeds max limit of 8 bytes/,
    );
  });

  test("zero-byte attachments stream as empty 200 bodies with content-length 0 and 416 for ranges", async () => {
    const { instance, dataDir } = await createTestApp({
      prefix: "inkade-w1-attach-zero-",
      inMemory: true,
      localAutoAuth: true,
    });
    const owner: Principal = makeOwnerPrincipal();
    const store = createLocalBlobObjectStore(join(dataDir, "attachments"));
    const empty = new Uint8Array(0);
    const sha = await sha256Hex(empty);
    const storageKey = contentAddressedStorageKey(owner.workspaceId, sha);
    expect(await store.putIfAbsent(storageKey, empty)).toBe(true);
    const attachment = await instance.kernel.blob.createAttachment(owner.workspaceId, {
      filename: "empty.txt",
      mimeType: "text/plain",
      byteSize: 0,
      sha256: sha,
      storageKey,
      uploadedByActorKey: owner.actorId,
      draftLeaseExpiresAt: null,
    });
    const fullRes = await instance.app.request(
      `http://127.0.0.1/api/v1/attachments/${attachment.id}/download`,
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-length")).toBe("0");
    expect((await fullRes.arrayBuffer()).byteLength).toBe(0);
    const rangedRes = await instance.app.request(
      `http://127.0.0.1/api/v1/attachments/${attachment.id}/download`,
      { headers: { range: "bytes=0-0" } },
    );
    expect(rangedRes.status).toBe(416);
    expect(rangedRes.headers.get("content-range")).toBe("bytes */0");
  });
});
