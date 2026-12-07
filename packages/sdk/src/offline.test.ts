import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { InkadeApiError, InkadeClient, inkadeQueryKeys } from "./index.ts";
import {
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  isLikelyNetworkError,
  MemoryOfflineCacheBackend,
  type OfflineMutationGateway,
} from "./offline.ts";
import { jsonResponse, makeTestDocument } from "./test-helpers.ts";

describe("packages/sdk root & offline entrypoint isolation", () => {
  test("root and offline entrypoints load without indexedDB or yjs globals and wire client/cache cleanly", async () => {
    expect(typeof globalThis.indexedDB).toBe("undefined");
    expect(inkadeQueryKeys.dailyOutline("2026-11-24")).toEqual([
      "inkade",
      "daily",
      "2026-11-24",
    ]);

    const seenUrls: string[] = [];
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: (input: string | URL | Request) => {
        seenUrls.push(
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        );
        return Promise.resolve(
          jsonResponse({ document: makeTestDocument({ id: asDocumentId("doc_probe") }) }),
        );
      },
    });
    const doc = await client.documents.get(asDocumentId("doc_probe"));
    expect(doc.id).toBe(asDocumentId("doc_probe"));
    expect(seenUrls).toEqual(["http://127.0.0.1:3456/api/v1/documents/doc_probe"]);

    const cache = new MemoryOfflineCacheBackend();
    await cache.putDocument(doc);
    expect((await cache.getDocument(asDocumentId("doc_probe")))?.id).toBe(asDocumentId("doc_probe"));
  });

  test("root and offline entrypoints exclude yjs, y-indexeddb, zod, and DOM APIs", async () => {
    for (const relEntry of ["index.ts", "offline.ts"]) {
      const entrypoint = resolve(import.meta.dir, relEntry);
      const result = await Bun.build({
        entrypoints: [entrypoint],
        target: "bun",
      });
      expect(result.success).toBe(true);
      expect(result.outputs.length).toBeGreaterThan(0);
      const code = await result.outputs[0]!.text();
      expect(code).not.toContain("y-indexeddb");
      expect(code).not.toContain("IndexeddbPersistence");
      expect(code).not.toContain("encodeStateVector");
      expect(code).not.toContain("document.createElement");
      expect(code).not.toContain("window.postMessage");
      expect(code).not.toContain("indexedDB");
      expect(code).not.toContain("toJSONSchema");
    }
  });

  test("@inkade/sdk/offline bundles cleanly with zero yjs/idb/lib0 imports and exposes queue helpers and isLikelyNetworkError", async () => {
    const built = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "offline.ts")],
      target: "bun",
      external: ["@inkade/core"],
    });
    expect(built.success).toBe(true);
    const code = await built.outputs[0]!.text();
    for (const pattern of [
      /from\s+["'](?:yjs|y-indexeddb|y-protocols|lib0|idb)(?:\/|["'])/,
      /require\(["'](?:yjs|y-indexeddb|y-protocols|lib0|idb)/,
      /y-indexeddb/,
      /y-protocols/,
      /\blib0\b/,
      /IndexeddbPersistence/,
      /indexedDB/,
      /Y\.Doc/,
      /encodeStateVector/,
      /"idb"|'idb'|"yjs"|'yjs'/,
    ]) {
      expect(pattern.test(code)).toBe(false);
    }

    const backend = new MemoryOfflineCacheBackend();
    const wsId = asWorkspaceId("ws_default");
    const queued = await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: wsId,
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Offline Queue Clip",
          contentMarkdown: "Hello",
        },
      },
      "mut_offline_1",
    );
    expect(queued.id).toBeTruthy();
    expect(await backend.listMutations()).toHaveLength(1);

    const flushed = await flushOfflineMutationQueue(backend, clientStub(wsId));
    expect(flushed.applied).toEqual([queued.id]);
    expect(await backend.listMutations()).toHaveLength(0);

    expect(isLikelyNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isLikelyNetworkError(new InkadeApiError(503, "UNAVAILABLE", "down"))).toBe(true);
    expect(isLikelyNetworkError(new InkadeApiError(400, "BAD_REQUEST", "bad"))).toBe(false);
  });
});

function clientStub(workspaceId: ReturnType<typeof asWorkspaceId>): OfflineMutationGateway {
  return {
    documents: {
      create: () => Promise.resolve(makeTestDocument({ id: asDocumentId("doc_flushed"), workspaceId })),
      update: () => Promise.resolve(makeTestDocument({ id: asDocumentId("doc_flushed"), workspaceId })),
    } as unknown as OfflineMutationGateway["documents"],
    outlineNodes: {
      batch: () => Promise.reject(new Error("unexpected")),
      dailyAppend: () => Promise.reject(new Error("unexpected")),
    } as unknown as OfflineMutationGateway["outlineNodes"],
  };
}
