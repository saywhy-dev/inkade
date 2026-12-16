import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  isClientDeterministicId,
  sha256Hex,
  type AttachmentId,
} from "@inkade/core";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { act, createElement, useRef } from "react";
import {
  createRoot,
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { SIDECAR_SECRET_HEADER } from "./api.ts";
import {
  createInkadeAttachmentResolver,
  extractAttachmentIdFromDownloadUrl,
  notifyAttachmentMetaReady,
  stageOfflineImageAttachment,
  useResolveDomAttachmentImages,
  useResolvedAttachmentUrl,
  type ResolvedAttachmentState,
} from "./attachment-resolver.ts";

function createStubObjectUrlPool() {
  let seq = 0;
  const created = new Map<string, Blob>();
  const revoked: string[] = [];

  return {
    created,
    revoked,
    createObjectUrl: (blob: Blob): string => {
      seq += 1;
      const url = `blob:inkade-test/${seq}`;
      created.set(url, blob);
      return url;
    },
    revokeObjectUrl: (url: string): void => {
      revoked.push(url);
    },
  };
}

describe("Wave 4A AttachmentResolver, Half-State Hot-Reload & Offline Image Stager", () => {
  const disposables: Array<() => Promise<void> | void> = [];
  let domHarness: WebDomHarness | null = null;

  afterEach(async () => {
    while (disposables.length > 0) {
      const cleanup = disposables.pop();
      if (cleanup) await cleanup();
    }
    domHarness?.cleanup();
    domHarness = null;
  });

  test("hits local pending blob in 0ms without touching network and shares ref-counted URL", async () => {
    const outboxStore = new MemoryOutboxStore("ns_att_local");
    const attId = asAttachmentId("att_01JLOCALPASTE0000001");
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await outboxStore.putPendingBlob({
      attachmentId: attId,
      documentId: asDocumentId("doc_local_1"),
      filename: "clip.png",
      mimeType: "image/png",
      byteSize: pngBytes.byteLength,
      sha256: sha256Hex(pngBytes),
      bytes: pngBytes,
      status: "pending_upload",
      createdAt: "2026-12-07T01:00:00.000Z",
      orphanedAt: null,
    });

    let fetchCount = 0;
    const pool = createStubObjectUrlPool();
    const resolver = createInkadeAttachmentResolver({
      outboxStore,
      fetchImpl: () => {
        fetchCount += 1;
        return Promise.reject(new Error("Network must not be called for pending local blob"));
      },
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    const first = await resolver.resolve(attId);
    const second = await resolver.resolve(attId);

    expect(fetchCount).toBe(0);
    expect(first.status).toBe("ready");
    expect(second.status).toBe("ready");
    if (first.status !== "ready" || second.status !== "ready") return;

    expect(first.url).toBe("blob:inkade-test/1");
    expect(second.url).toBe(first.url);
    expect(pool.created.size).toBe(1);

    const blob = pool.created.get(first.url);
    expect(blob).toBeDefined();
    expect(blob?.type).toBe("image/png");
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(pngBytes);

    first.release();
    expect(pool.revoked).toEqual([]);
    second.release();
    expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
  });

  test("attaches credentials, Authorization Bearer, and X-Inkade-Sidecar-Secret on authenticated fetch", async () => {
    const attId = asAttachmentId("att_01JAUTHFETCH00000002");
    const calls: Array<{ readonly url: string; readonly init?: RequestInit | undefined }> = [];
    const pool = createStubObjectUrlPool();

    const resolver = createInkadeAttachmentResolver({
      getBaseUrl: () => "https://notes.example.com/",
      getBearerToken: () => "tok_desktop_bearer_xyz",
      getSidecarSecret: () => "sidecar_secret_987",
      fetchImpl: (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calls.push({ url, init });
        return Promise.resolve(
          new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-type": "image/webp" },
          }),
        );
      },
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    const result = await resolver.resolve(attId);
    expect(result.status).toBe("ready");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://notes.example.com/api/v1/attachments/${encodeURIComponent(attId)}/download`,
    );
    expect(calls[0]?.init?.credentials).toBe("include");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok_desktop_bearer_xyz");
    expect(headers.get(SIDECAR_SECRET_HEADER)).toBe("sidecar_secret_987");

    if (result.status === "ready") {
      result.release();
    }
    expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
  });

  test("shares 1 Blob URL across callers, keeps alive past 1st release & invalidate, and revokes on 2nd release", async () => {
    const attId = asAttachmentId("att_01JREFCOUNT000000003");
    let fetchCount = 0;
    const pool = createStubObjectUrlPool();

    const resolver = createInkadeAttachmentResolver({
      getBaseUrl: () => "http://127.0.0.1:3456",
      fetchImpl: () => {
        fetchCount += 1;
        return Promise.resolve(
          new Response(new Uint8Array([10, 20, fetchCount]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
      },
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    const [caller1, caller2] = await Promise.all([
      resolver.resolve(attId),
      resolver.resolve(attId),
    ]);

    expect(fetchCount).toBe(1);
    expect(pool.created.size).toBe(1);
    expect(caller1.status).toBe("ready");
    expect(caller2.status).toBe("ready");
    if (caller1.status !== "ready" || caller2.status !== "ready") return;
    expect(caller1.url).toBe("blob:inkade-test/1");
    expect(caller2.url).toBe("blob:inkade-test/1");

    // 1st release (even if invoked redundantly) must keep URL alive for caller2.
    caller1.release();
    caller1.release();
    expect(pool.revoked).toEqual([]);

    // Invalidation removes from active cache for future callers without prematurely revoking caller2's URL.
    resolver.invalidate(attId);
    expect(pool.revoked).toEqual([]);

    const caller3 = await resolver.resolve(attId);
    expect(fetchCount).toBe(2);
    expect(pool.created.size).toBe(2);
    expect(caller3.status).toBe("ready");
    if (caller3.status !== "ready") return;
    expect(caller3.url).toBe("blob:inkade-test/2");

    // 2nd release after invalidate now drops old entry refCount to 0 and revokes URL #1 only.
    caller2.release();
    expect(pool.revoked).toEqual(["blob:inkade-test/1"]);

    caller3.release();
    expect(pool.revoked).toEqual(["blob:inkade-test/1", "blob:inkade-test/2"]);
  });

  test("never caches 404 X-Inkade-Attachment-Status: uploading and heals to ready on 200", async () => {
    const attId = asAttachmentId("att_01JHALFSTATE00000004");
    let serverReady = false;
    let fetchCount = 0;
    const pool = createStubObjectUrlPool();

    const resolver = createInkadeAttachmentResolver({
      getBaseUrl: () => "",
      fetchImpl: () => {
        fetchCount += 1;
        if (!serverReady) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), {
              status: 404,
              headers: {
                "content-type": "application/json",
                "x-inkade-attachment-status": "uploading",
              },
            }),
          );
        }
        return Promise.resolve(
          new Response(new Uint8Array([9, 8, 7]), {
            status: 200,
            headers: { "content-type": "image/jpeg" },
          }),
        );
      },
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    const first = await resolver.resolve(attId);
    expect(first).toEqual({ status: "uploading" });
    expect(pool.created.size).toBe(0);

    // Must hit network again rather than returning a cached 404.
    const second = await resolver.resolve(attId);
    expect(second).toEqual({ status: "uploading" });
    expect(fetchCount).toBe(2);

    serverReady = true;
    const third = await resolver.resolve(attId);
    expect(third.status).toBe("ready");
    expect(fetchCount).toBe(3);
    if (third.status === "ready") {
      expect(third.url).toBe("blob:inkade-test/1");
      third.release();
    }

    // Plain 404 (without uploading header) and network throws degrade to unavailable cleanly.
    const plainMissing = asAttachmentId("att_01JPLAINMISSING00005");
    const errResolver = createInkadeAttachmentResolver({
      fetchImpl: (input) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (u.includes(plainMissing)) {
          return Promise.resolve(new Response("missing", { status: 404 }));
        }
        return Promise.reject(new Error("offline"));
      },
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => errResolver.dispose());

    expect(await errResolver.resolve(plainMissing)).toEqual({
      status: "unavailable",
      reason: "HTTP 404",
    });
    expect(await errResolver.resolve(asAttachmentId("att_01JNETERR00000000006"))).toEqual({
      status: "unavailable",
      reason: "offline",
    });
  });

  test("dispose() revokes all active and invalidated-but-held Blob URLs cleanly", async () => {
    const attA = asAttachmentId("att_01JDISPOSEA000000007");
    const attB = asAttachmentId("att_01JDISPOSEB000000008");
    const pool = createStubObjectUrlPool();

    const resolver = createInkadeAttachmentResolver({
      fetchImpl: () =>
        Promise.resolve(
          new Response(new Uint8Array([1, 2]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        ),
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });

    const resA1 = await resolver.resolve(attA);
    const resA2 = await resolver.resolve(attA);
    const resB = await resolver.resolve(attB);
    expect(resA1.status).toBe("ready");
    expect(resA2.status).toBe("ready");
    expect(resB.status).toBe("ready");

    // Invalidate attB while resB still holds a reference; dispose() must still revoke it.
    resolver.invalidate(attB);
    expect(pool.revoked).toEqual([]);

    resolver.dispose();
    expect(pool.revoked).toEqual(["blob:inkade-test/1", "blob:inkade-test/2"]);

    // Subsequent late release() calls must be safe no-ops without double-revoking.
    if (resA1.status === "ready") resA1.release();
    if (resA2.status === "ready") resA2.release();
    if (resB.status === "ready") resB.release();
    expect(pool.revoked).toEqual(["blob:inkade-test/1", "blob:inkade-test/2"]);

    expect(await resolver.resolve(attA)).toEqual({
      status: "unavailable",
      reason: "AttachmentResolver disposed",
    });
  });

  test("stageOfflineImageAttachment produces deterministic att_<ulid> URL and stages blob in SyncEngine", async () => {
    const replicaStore = new MemoryReplicaStore("ns_stage_img");
    const outboxStore = new MemoryOutboxStore("ns_stage_img");
    const transport = createSdkSyncTransport(createTestInkadeClient());
    const engine = new SyncEngine({
      namespace: "ns_stage_img",
      replicaStore,
      outboxStore,
      transport,
      initialOnline: false,
    });
    disposables.push(() => engine.stop());

    const docId = asDocumentId("doc_01JSTAGEIMAGE0000001");
    const rawBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
    const staged = await stageOfflineImageAttachment(engine, {
      documentId: docId,
      file: {
        name: "architecture.png",
        type: "image/png",
        arrayBuffer: () =>
          Promise.resolve(
            rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
          ),
      },
    });

    expect(isClientDeterministicId("att", staged.attachmentId)).toBe(true);
    expect(staged.url).toBe(`/api/v1/attachments/${staged.attachmentId}/download`);
    expect(staged.filename).toBe("architecture.png");
    expect(staged.sha256).toBe(sha256Hex(rawBytes));

    const storedBlob = await outboxStore.getPendingBlob(staged.attachmentId);
    expect(storedBlob).not.toBeNull();
    expect(storedBlob?.documentId).toBe(docId);
    expect(storedBlob?.filename).toBe("architecture.png");
    expect(storedBlob?.mimeType).toBe("image/png");
    expect(storedBlob?.status).toBe("pending_upload");
    expect(storedBlob?.bytes).toEqual(rawBytes);

    const pool = createStubObjectUrlPool();
    const resolver = createInkadeAttachmentResolver({
      outboxStore,
      fetchImpl: () => Promise.reject(new Error("Should resolve offline from outboxStore")),
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    const resolved = await resolver.resolve(staged.attachmentId);
    expect(resolved.status).toBe("ready");
    if (resolved.status === "ready") {
      expect(resolved.url).toBe("blob:inkade-test/1");
      resolved.release();
    }
    expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
  });

  test("useResolvedAttachmentUrl hot-reloads uploading half-state on notifyAttachmentMetaReady and releases on unmount", async () => {
    domHarness = installWebDomHarness({ locale: "en-US" });
    const att1 = asAttachmentId("att_01JHOOKHOTRELOAD0009");
    const att2 = asAttachmentId("att_01JHOOKHOTRELOAD0010");
    const unrelatedAtt = asAttachmentId("att_01JUNRELATED00000011");

    let att1Ready = false;
    let att1Fetches = 0;
    const pool = createStubObjectUrlPool();

    const resolver = createInkadeAttachmentResolver({
      fetchImpl: (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes(att1)) {
          att1Fetches += 1;
          if (!att1Ready) {
            return Promise.resolve(
              new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), {
                status: 404,
                headers: { "X-Inkade-Attachment-Status": "uploading" },
              }),
            );
          }
          return Promise.resolve(
            new Response(new Uint8Array([5, 6, 7]), {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
          );
        }
        return Promise.resolve(
          new Response(new Uint8Array([8, 9]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
      },
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    let latestState: ResolvedAttachmentState | null = null;
    const getLatestState = (): ResolvedAttachmentState | null => latestState;
    function AttachmentImageProbe({ id }: { readonly id: AttachmentId }) {
      const resolved = useResolvedAttachmentUrl(resolver, id);
      latestState = resolved;
      return createElement("div", {
        "data-status": resolved.status,
        "data-url": resolved.url ?? "",
      });
    }

    const root = createRoot(domHarness.container);
    try {
      await act(async () => {
        root.render(createElement(AttachmentImageProbe, { id: att1 }));
        await Promise.resolve();
      });

      await waitForCondition(() => getLatestState()?.status === "uploading", {
        label: "hook settles to uploading half-state",
      });
      expect(att1Fetches).toBe(1);
      expect(pool.created.size).toBe(0);

      // Unrelated attachment notification must not trigger re-fetch.
      await act(async () => {
        notifyAttachmentMetaReady(unrelatedAtt);
        await Promise.resolve();
      });
      expect(att1Fetches).toBe(1);

      // Deliver matching attachment_meta readiness -> auto hot-reload to ready!
      att1Ready = true;
      await act(async () => {
        notifyAttachmentMetaReady(att1);
        await Promise.resolve();
      });

      await waitForCondition(() => getLatestState()?.status === "ready", {
        label: "hook hot-reloads to ready URL",
      });
      expect(att1Fetches).toBe(2);
      expect(getLatestState()).toEqual({ status: "ready", url: "blob:inkade-test/1" });
      expect(pool.revoked).toEqual([]);

      // Switching attachmentId releases & revokes att1 and resolves att2.
      await act(async () => {
        root.render(createElement(AttachmentImageProbe, { id: att2 }));
        await Promise.resolve();
      });

      await waitForCondition(
        () => getLatestState()?.status === "ready" && getLatestState()?.url === "blob:inkade-test/2",
        { label: "hook switches cleanly to second attachment" },
      );
      expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }

    expect(pool.revoked).toEqual(["blob:inkade-test/1", "blob:inkade-test/2"]);
  });

  test("useResolvedAttachmentUrl releases pending resolve if unmounted mid-flight and defaults to global URL helpers", async () => {
    domHarness = installWebDomHarness({ locale: "en-US" });
    const attId = asAttachmentId("att_01JUNMOUNTMID0000012");
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = spyOn(URL, "createObjectURL").mockImplementation(() => {
      const next = `blob:global-mock/${createdUrls.length + 1}`;
      createdUrls.push(next);
      return next;
    });
    const revokeSpy = spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revokedUrls.push(url);
    });
    disposables.push(() => {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    });

    let resolveFetch!: (value: Response) => void;
    const resolver = createInkadeAttachmentResolver({
      fetchImpl: () =>
        new Promise<Response>((res) => {
          resolveFetch = res;
        }),
    });
    disposables.push(() => resolver.dispose());

    function Probe() {
      const state = useResolvedAttachmentUrl(resolver, attId);
      return createElement("div", { "data-status": state.status });
    }

    const root = createRoot(domHarness.container);
    await act(async () => {
      root.render(createElement(Probe));
      await Promise.resolve();
    });

    // Unmount before fetch resolves.
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });

    // Even if fetch settles afterward, no Blob URL should leak.
    await act(async () => {
      resolveFetch(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );
      await Promise.resolve();
    });

    expect(createdUrls.length).toBe(revokedUrls.length);
  });

  test("useResolveDomAttachmentImages resolves DOM attachment imgs, hot-reloads uploading state, and releases ref-counts on unmount", async () => {
    domHarness = installWebDomHarness({ locale: "en-US" });
    const pool = createStubObjectUrlPool();
    const outbox = new MemoryOutboxStore("ns_dom_imgs");
    const offlineAttId = asAttachmentId("att_01JDOMOFFLINE000001");
    const uploadingAttId = asAttachmentId("att_01JDOMUPLOADING0002");

    await outbox.putPendingBlob({
      attachmentId: offlineAttId,
      documentId: asDocumentId("doc_1"),
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: 3,
      sha256: "abc",
      bytes: new Uint8Array([1, 2, 3]),
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });

    let serverReady = false;
    const resolver = createInkadeAttachmentResolver({
      outboxStore: outbox,
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
      fetchImpl: () => {
        if (!serverReady) {
          return Promise.resolve(
            new Response(null, {
              status: 404,
              headers: { "X-Inkade-Attachment-Status": "uploading" },
            }),
          );
        }
        return Promise.resolve(
          new Response(new Uint8Array([9, 8, 7]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
      },
    });
    disposables.push(() => resolver.dispose());

    expect(extractAttachmentIdFromDownloadUrl(`/api/v1/attachments/${offlineAttId}/download?raw=1`)).toBe(
      offlineAttId,
    );
    expect(extractAttachmentIdFromDownloadUrl("blob:http://localhost/123")).toBeNull();

    function DomImgContainer({ contentSignal }: { readonly contentSignal: string }) {
      const ref = useRef<HTMLDivElement>(null);
      useResolveDomAttachmentImages(ref, resolver, contentSignal);
      return createElement(
        "div",
        { ref },
        createElement("img", {
          "data-testid": "offline-img",
          src: `/api/v1/attachments/${offlineAttId}/download`,
        }),
        createElement("img", {
          "data-testid": "uploading-img",
          src: `/api/v1/attachments/${uploadingAttId}/download`,
        }),
      );
    }

    const root = createRoot(domHarness.container);
    await act(async () => {
      root.render(createElement(DomImgContainer, { contentSignal: "v1" }));
      await Promise.resolve();
    });

    await waitForCondition(
      () => {
        const off = domHarness!.container.querySelector<HTMLImageElement>('[data-testid="offline-img"]');
        const up = domHarness!.container.querySelector<HTMLImageElement>('[data-testid="uploading-img"]');
        return (
          off?.getAttribute("src")?.startsWith("blob:") === true &&
          up?.dataset.inkadeAttachmentStatus === "uploading"
        );
      },
      { label: "offline img resolved to blob and uploading img marked uploading" },
    );

    // Content markdown updates rescan the DOM without tearing down live blob URLs.
    const offlineSrcBefore = domHarness.container
      .querySelector<HTMLImageElement>('[data-testid="offline-img"]')
      ?.getAttribute("src");
    await act(async () => {
      root.render(createElement(DomImgContainer, { contentSignal: "v2" }));
      await Promise.resolve();
    });
    expect(
      domHarness.container
        .querySelector<HTMLImageElement>('[data-testid="offline-img"]')
        ?.getAttribute("src"),
    ).toBe(offlineSrcBefore);
    expect(pool.revoked.length).toBe(0);

    serverReady = true;
    await act(async () => {
      notifyAttachmentMetaReady(uploadingAttId);
      await Promise.resolve();
    });

    await waitForCondition(
      () => {
        const up = domHarness!.container.querySelector<HTMLImageElement>('[data-testid="uploading-img"]');
        return up?.getAttribute("src")?.startsWith("blob:") === true && up.dataset.inkadeAttachmentStatus === "ready";
      },
      { label: "uploading img hot-reloaded on notifyAttachmentMetaReady" },
    );

    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(pool.revoked.length).toBe(pool.created.size);
  });

  test("useResolveDomAttachmentImages keeps tracker alive across contentSignal rescans and restores rewritten src", async () => {
    domHarness = installWebDomHarness({ locale: "en-US" });
    const pool = createStubObjectUrlPool();
    const outbox = new MemoryOutboxStore("ns_dom_signal");
    const attId = asAttachmentId("att_01JDOMSIGNAL0000013");
    await outbox.putPendingBlob({
      attachmentId: attId,
      documentId: asDocumentId("doc_signal"),
      filename: "signal.png",
      mimeType: "image/png",
      byteSize: 2,
      sha256: "signal",
      bytes: new Uint8Array([4, 5]),
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });
    const resolver = createInkadeAttachmentResolver({
      outboxStore: outbox,
      fetchImpl: () => Promise.reject(new Error("Network must not be used for pending blob")),
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());
    const resolveSpy = spyOn(resolver, "resolve");
    const downloadUrl = `/api/v1/attachments/${attId}/download`;

    function SignalContainer({ contentSignal }: { readonly contentSignal: string }) {
      const ref = useRef<HTMLDivElement>(null);
      useResolveDomAttachmentImages(ref, resolver, contentSignal);
      return createElement(
        "div",
        { ref },
        createElement("img", { "data-testid": "signal-img", src: downloadUrl }),
      );
    }

    const root = createRoot(domHarness.container);
    try {
      await act(async () => {
        root.render(createElement(SignalContainer, { contentSignal: "v1" }));
        await Promise.resolve();
      });
      const img = domHarness.container.querySelector<HTMLImageElement>('[data-testid="signal-img"]');
      await waitForCondition(() => img?.getAttribute("src")?.startsWith("blob:") === true, {
        label: "signal img resolves to blob URL",
      });
      const blobUrl = img!.getAttribute("src")!;
      expect(resolveSpy).toHaveBeenCalledTimes(1);
      expect(pool.created.size).toBe(1);

      // Simulate React/ProseMirror rewriting src, then rescan via a contentSignal change.
      await act(async () => {
        img!.setAttribute("src", downloadUrl);
        root.render(createElement(SignalContainer, { contentSignal: "v2" }));
        await Promise.resolve();
      });

      expect(img!.getAttribute("src")).toBe(blobUrl);
      expect(resolveSpy).toHaveBeenCalledTimes(1);
      expect(pool.revoked).toEqual([]);
      expect(pool.created.size).toBe(1);
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
    expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
  });

  test("useResolveDomAttachmentImages binds when containerRef.current appears after initial null render", async () => {
    domHarness = installWebDomHarness({ locale: "en-US" });
    const pool = createStubObjectUrlPool();
    const outbox = new MemoryOutboxStore("ns_dom_delayed");
    const attId = asAttachmentId("att_01JDOMDELAYED00014");
    await outbox.putPendingBlob({
      attachmentId: attId,
      documentId: asDocumentId("doc_delayed"),
      filename: "delayed.png",
      mimeType: "image/png",
      byteSize: 1,
      sha256: "delayed",
      bytes: new Uint8Array([6]),
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });
    const resolver = createInkadeAttachmentResolver({
      outboxStore: outbox,
      fetchImpl: () => Promise.reject(new Error("Network must not be used for pending blob")),
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    function DelayedContainer({ mounted }: { readonly mounted: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useResolveDomAttachmentImages(ref, resolver, "stable");
      if (!mounted) return null;
      return createElement(
        "div",
        { ref },
        createElement("img", {
          "data-testid": "delayed-img",
          src: `/api/v1/attachments/${attId}/download`,
        }),
      );
    }

    const root = createRoot(domHarness.container);
    try {
      await act(async () => {
        root.render(createElement(DelayedContainer, { mounted: false }));
        await Promise.resolve();
      });
      expect(domHarness.container.querySelector("img")).toBeNull();

      await act(async () => {
        root.render(createElement(DelayedContainer, { mounted: true }));
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          domHarness!.container
            .querySelector<HTMLImageElement>('[data-testid="delayed-img"]')
            ?.getAttribute("src")
            ?.startsWith("blob:") === true,
        { label: "delayed container img resolves after ref mounts" },
      );
      expect(pool.created.size).toBe(1);
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
    expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
  });

  test("useResolveDomAttachmentImages rebinds on container swap with unchanged contentSignal and releases old refs", async () => {
    domHarness = installWebDomHarness({ locale: "en-US" });
    const pool = createStubObjectUrlPool();
    const outbox = new MemoryOutboxStore("ns_dom_swap");
    const attA = asAttachmentId("att_01JDOMSWAPA0000015");
    const attB = asAttachmentId("att_01JDOMSWAPB0000016");
    await outbox.putPendingBlob({
      attachmentId: attA,
      documentId: asDocumentId("doc_swap"),
      filename: "a.png",
      mimeType: "image/png",
      byteSize: 1,
      sha256: "a",
      bytes: new Uint8Array([7]),
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.putPendingBlob({
      attachmentId: attB,
      documentId: asDocumentId("doc_swap"),
      filename: "b.png",
      mimeType: "image/png",
      byteSize: 1,
      sha256: "b",
      bytes: new Uint8Array([8]),
      status: "pending_upload",
      createdAt: "2026-12-07T00:00:00.000Z",
      orphanedAt: null,
    });
    const resolver = createInkadeAttachmentResolver({
      outboxStore: outbox,
      fetchImpl: () => Promise.reject(new Error("Network must not be used for pending blob")),
      createObjectUrl: pool.createObjectUrl,
      revokeObjectUrl: pool.revokeObjectUrl,
    });
    disposables.push(() => resolver.dispose());

    function SwapContainer({ stage }: { readonly stage: "a" | "b" }) {
      const ref = useRef<HTMLDivElement>(null);
      useResolveDomAttachmentImages(ref, resolver, "unchanged-content-signal");
      const attId = stage === "a" ? attA : attB;
      return createElement(
        "div",
        { key: stage, ref, "data-stage": stage },
        createElement("img", {
          "data-testid": `swap-img-${stage}`,
          src: `/api/v1/attachments/${attId}/download`,
        }),
      );
    }

    const root = createRoot(domHarness.container);
    try {
      await act(async () => {
        root.render(createElement(SwapContainer, { stage: "a" }));
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          domHarness!.container
            .querySelector<HTMLImageElement>('[data-testid="swap-img-a"]')
            ?.getAttribute("src")
            ?.startsWith("blob:") === true,
        { label: "divA img resolves" },
      );
      expect(pool.created.size).toBe(1);
      expect(pool.revoked).toEqual([]);

      await act(async () => {
        root.render(createElement(SwapContainer, { stage: "b" }));
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          domHarness!.container
            .querySelector<HTMLImageElement>('[data-testid="swap-img-b"]')
            ?.getAttribute("src")
            ?.startsWith("blob:") === true,
        { label: "divB img resolves after container swap with unchanged contentSignal" },
      );
      expect(pool.created.size).toBe(2);
      expect(pool.revoked).toEqual(["blob:inkade-test/1"]);
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
    expect(pool.revoked).toEqual(["blob:inkade-test/1", "blob:inkade-test/2"]);
  });
});
