import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { asDocumentAssetId, asDocumentId, asEventId, asSpaceId, asWorkspaceId } from "@inkade/core";
import {
  buildMultipartBody,
  computeExponentialBackoffMs,
  createInkadeClient,
  ENTITY_INVALIDATION_DISPATCH,
  inkadeQueryKeys,
  isLikelyNetworkError,
  parseApiErrorFromResponse,
  parseSseDataPayloads,
  type FetchLike,
} from "./index.ts";
import { applyInkadeEventToQueryCache } from "./react/realtime.ts";

describe("sdk transport encoding, SSE framing & entity invalidation contracts", () => {
  test("contextPacks.update and delete encode packId path segment with encodeURIComponent", async () => {
    const requested: string[] = [];
    const fakeFetch: FetchLike = (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requested.push(url);
      return Promise.resolve(
        new Response(JSON.stringify({ pack: { id: "cpk_1" }, deleted: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456///",
      fetch: fakeFetch,
    });

    expect(client.getConnectionConfig().baseUrl).toBe("http://127.0.0.1:3456");
    await client.contextPacks.update("cpk/with space" as never, { name: "Updated" });
    await client.contextPacks.delete("cpk/with space" as never);

    expect(requested).toEqual([
      "http://127.0.0.1:3456/api/v1/context-packs/cpk%2Fwith%20space",
      "http://127.0.0.1:3456/api/v1/context-packs/cpk%2Fwith%20space",
    ]);
  });

  test("shared HTTP, backoff, multipart, network, and SSE parsing primitives work consistently", async () => {
    expect(computeExponentialBackoffMs(1, { initialDelayMs: 500, maxDelayMs: 5000 })).toBe(500);
    expect(computeExponentialBackoffMs(4, { initialDelayMs: 500, maxDelayMs: 3000 })).toBe(3000);

    // Full jitter randomizes inside the exponential cap so clients cannot re-synchronize.
    expect(
      computeExponentialBackoffMs(4, {
        initialDelayMs: 100,
        maxDelayMs: 10_000,
        jitter: "full",
        random: () => 0,
      }),
    ).toBe(0);
    expect(
      computeExponentialBackoffMs(4, {
        initialDelayMs: 100,
        maxDelayMs: 10_000,
        jitter: "full",
        random: () => 0.5,
      }),
    ).toBe(400);
    const jittered = Array.from({ length: 64 }, () =>
      computeExponentialBackoffMs(4, { initialDelayMs: 100, jitter: "full" }),
    );
    expect(jittered.every((ms) => ms >= 0 && ms <= 800)).toBe(true);
    expect(new Set(jittered).size).toBeGreaterThan(1);
    expect(isLikelyNetworkError(new TypeError("Failed to fetch"))).toBe(true);

    const errRes = new Response(
      JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "Bad field" } }),
      { status: 422, headers: { "content-type": "application/json" } },
    );
    const parsedErr = await parseApiErrorFromResponse(errRes);
    expect(parsedErr.status).toBe(422);
    expect(parsedErr.code).toBe("VALIDATION_ERROR");
    expect(parsedErr.message).toBe("Bad field");

    const form = buildMultipartBody(
      { file: { data: new Uint8Array([1, 2, 3]), filename: "note.txt", mimeType: "text/plain" } },
      { spaceId: "spc_1", emptyField: undefined },
    );
    expect(form.get("spaceId")).toBe("spc_1");
    expect(form.has("emptyField")).toBe(false);
    expect(form.get("file")).toBeTruthy();

    const payloads = parseSseDataPayloads(
      "event: message\r\ndata: {\"a\":1}\r\n\r\ndata: line1\ndata: line2\n\n",
    );
    expect(payloads).toEqual(['{"a":1}', "line1\nline2"]);
  });

  test("ENTITY_INVALIDATION_DISPATCH covers entity.changed dispatch and prefix query keys stay stable", () => {
    const docId = asDocumentId("doc_dispatch");
    const assetId = asDocumentAssetId("ast_1");
    const invalidated: unknown[] = [];
    const queryClient = {
      invalidateQueries: (opts: { queryKey: readonly unknown[] }) => {
        invalidated.push(opts.queryKey);
        return Promise.resolve();
      },
    } as Pick<QueryClient, "invalidateQueries">;

    expect(inkadeQueryKeys.searchPrefix()).toEqual(["inkade", "search"]);
    expect(inkadeQueryKeys.entityCommentsPrefix()).toEqual(["inkade", "entity-comments"]);
    expect(typeof ENTITY_INVALIDATION_DISPATCH.document_asset).toBe("function");
    expect(typeof ENTITY_INVALIDATION_DISPATCH.object_blob).toBe("function");
    expect(typeof ENTITY_INVALIDATION_DISPATCH.object_type).toBe("function");

    applyInkadeEventToQueryCache(queryClient, {
      seq: 2,
      eventId: asEventId("evt_dispatch_custom"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      documentId: undefined,
      actorType: "human",
      timestamp: "2026-12-06T00:00:00.000Z",
      type: "entity.changed",
      payload: { entity: "custom:book", action: "created", entityId: "obj_1", entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null },
    });
    expect(invalidated).toContainEqual(inkadeQueryKeys.entitiesQueryPrefix());

    applyInkadeEventToQueryCache(queryClient, {
      seq: 1,
      eventId: asEventId("evt_dispatch"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      documentId: docId,
      actorType: "agent",
      timestamp: "2026-12-06T00:00:00.000Z",
      type: "entity.changed",
      payload: { entity: "document_asset", action: "updated", entityId: assetId, entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null },
    });

    expect(invalidated).toContainEqual(inkadeQueryKeys.pdfAsset(assetId));
    expect(invalidated).toContainEqual(inkadeQueryKeys.pdfAssetByDocument(docId));
  });
});
