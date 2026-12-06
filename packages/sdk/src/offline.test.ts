import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { InkadeClient, inkadeQueryKeys } from "./index.ts";
import { MemoryOfflineCacheBackend } from "./offline.ts";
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
});
