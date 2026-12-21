import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import {
  mirrorImagesAndPatchDocument,
  prepareClipImages,
  uploadPreparedClipImages,
} from "./image-mirror.ts";

describe("@inkade/clipper image-mirror deadlines, cancellation, and unknown write outcomes", () => {
  test("per-image deadline covers all redirect hops without resetting per hop", async () => {
    let hops = 0;
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
      origSetTimeout(fn, ms === 15_000 ? 110 : ms, ...(args as []))) as typeof setTimeout;
    const startedAt = Date.now();
    try {
      const res = await prepareClipImages({
        originalMarkdown: "![](https://cdn.example.com/hop-0.png)",
        imageUrls: ["https://cdn.example.com/hop-0.png"],
        fetchFn: (_input: RequestInfo | URL, init?: RequestInit) => {
          hops += 1;
          return new Promise<Response>((resolve, reject) => {
            const t = origSetTimeout(() => {
              resolve(
                new Response(null, {
                  status: 302,
                  headers: { location: `https://cdn.example.com/hop-${hops}.png` },
                }),
              );
            }, 55);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(t);
              reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
            });
          });
        },
      });
      expect(res.preparedImages).toHaveLength(0);
      expect(res.failedImages).toBe(1);
      expect(res.timedOut).toBe(true);
      expect(hops).toBeLessThan(4);
      expect(Date.now() - startedAt).toBeLessThan(600);
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
  });

  test("prepareClipImages and mirrorImagesAndPatchDocument honor caller AbortSignal", async () => {
    const ac = new AbortController();
    let fetchAborted = false;
    const pending = prepareClipImages({
      originalMarkdown: "![](https://cdn.example.com/a.png)",
      imageUrls: ["https://cdn.example.com/a.png"],
      signal: ac.signal,
      fetchFn: (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            fetchAborted = true;
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
    });
    await Bun.sleep(15);
    ac.abort();
    const res = await pending;
    expect(fetchAborted).toBe(true);
    expect(res.aborted).toBe(true);
    expect(res.preparedImages).toHaveLength(0);

    // Unknown upload timeout is reported via unknownOutcomeIds instead of silently dropped.
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      requestTimeoutMs: 30,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
    });
    const attId = asAttachmentId("att_timeout_1");
    const uploadRes = await uploadPreparedClipImages(client, asDocumentId("doc_1"), [
      {
        originalUrl: "https://cdn.example.com/a.png",
        attachmentId: attId,
        downloadUrl: `/api/v1/attachments/${attId}/download`,
        filename: "a.png",
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2, 3]),
        sha256: "a".repeat(64),
      },
    ]);
    expect(uploadRes.uploadedCount).toBe(0);
    expect(uploadRes.timedOutCount).toBe(1);
    expect(uploadRes.unknownOutcomeIds).toEqual([attId]);

    // Mirror propagates unknown outcome from secondary documents.update after sync.push.
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/sync/push")) {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(rawBody) as { mutations: Array<{ mutationId: string }> };
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: "h",
              syncEpoch: "ep_1",
              serverCurrentSeq: 2,
              results: [
                {
                  mutationId: body.mutations[0]!.mutationId,
                  status: "applied",
                  canonicalEntityId: "doc_m1",
                  newVersion: 2,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_m1")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        });
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
        });
      });
    };
    const mirrorClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      requestTimeoutMs: 40,
      fetch: apiFetch,
    });
    const mirrorRes = await mirrorImagesAndPatchDocument(mirrorClient, {
      documentId: asDocumentId("doc_m1"),
      expectedVersion: 1,
      originalMarkdown: "![a](https://cdn.example.com/a.png)",
      imageUrls: ["https://cdn.example.com/a.png"],
      baseSourceMeta: { origin: "test" },
      fetchFn: () =>
        Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        ),
    });
    expect(mirrorRes.outcomeUnknown).toBe(true);
    expect(mirrorRes.uploadUnknownIds?.length).toBe(1);
  });
});
