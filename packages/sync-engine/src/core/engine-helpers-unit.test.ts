import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asObjectId,
  asOutlineNodeId,
  asSpaceId,
  measureSyncPushRequestUtf8Bytes,
  LOCAL_SYNC_STORAGE_VERSION,
  type CustomEntityType,
} from "@inkade/core";
import {
  blockEngineForProtocolVersionMismatch,
  buildEngineStateSnapshot,
  buildSearchDocInputFromRecord,
  callWithEngineTimeout,
  computePushBackoffMs,
  createInitialMeta,
  extractBucketDrift,
  extractErrorCode,
  extractErrorMessage,
  extractErrorStatus,
  getSyncOpContainerEntityId,
  isCustomObjectLifecycleOp,
  isCustomObjectPatchOp,
  isCustomObjectUpsertOp,
  isPayloadTooLargeError,
  isProtocolVersionMismatchError,
  isQuotaExceededError,
  isSessionExpiredError,
  isTimeoutOrAbortError,
  isTokenRevokedError,
  isValidationBadRequestError,
  resolveInitialOnline,
  UnknownSyncEntityTypeError,
  validateWorkspaceSchemaVersion,
} from "./engine-helpers.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { EngineTimerController } from "./engine-timers.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const SPC_ID = asSpaceId("spc_helpers_u");
const CUSTOM_TYPE: CustomEntityType = "custom:helper_card";

describe("engine-helpers pure unit boundaries", () => {
  test("covers custom op guards, error classifiers, search doc builder, bucket drift, snapshot stability, and callWithEngineTimeout", async () => {
    expect(
      isCustomObjectUpsertOp({
        op: "object.upsert",
        entityType: CUSTOM_TYPE,
        entityId: asObjectId("obj_x"),
        payload: { spaceId: SPC_ID, title: "X", data: {} },
      }),
    ).toBe(true);
    expect(
      isCustomObjectUpsertOp({
        op: "object.patch",
        entityType: CUSTOM_TYPE,
        entityId: asObjectId("obj_x"),
        patch: {},
      }),
    ).toBe(false);
    expect(
      isCustomObjectPatchOp({
        op: "object.patch",
        entityType: CUSTOM_TYPE,
        entityId: asObjectId("obj_x"),
        patch: {},
      }),
    ).toBe(true);
    expect(
      isCustomObjectPatchOp({
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        patch: {},
      }),
    ).toBe(false);
    expect(
      isCustomObjectLifecycleOp({
        op: "object.lifecycle",
        entityType: CUSTOM_TYPE,
        entityId: asObjectId("obj_x"),
        transition: "archive",
      }),
    ).toBe(true);
    expect(
      isCustomObjectLifecycleOp({
        op: "object.patch",
        entityType: CUSTOM_TYPE,
        entityId: asObjectId("obj_x"),
        patch: {},
      }),
    ).toBe(false);
    expect(
      getSyncOpContainerEntityId({
        op: "prose.patch",
        documentId: asDocumentId("doc_id_p"),
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        contentMarkdown: "x",
        referencedAttachmentIds: [],
      }),
    ).toBe("doc_id_p");
    expect(
      getSyncOpContainerEntityId({
        op: "daily.append",
        entityId: "daily:2026-12-21",
        date: "2026-12-21",
        nodeId: asOutlineNodeId("nod_daily_1"),
        input: { contentMarkdown: "entry" },
      }),
    ).toBe("daily:2026-12-21");
    expect(
      getSyncOpContainerEntityId({
        op: "object.upsert",
        entityType: CUSTOM_TYPE,
        entityId: asObjectId("obj_x"),
        payload: { spaceId: SPC_ID, title: "X", data: {} },
      }),
    ).toBe("obj_x");

    expect(measureSyncPushRequestUtf8Bytes({ clientId: "中", mutations: [] })).toBe(
      new TextEncoder().encode(JSON.stringify({ clientId: "中", mutations: [] })).byteLength,
    );
    expect(extractErrorStatus(null)).toBeNull();
    expect(extractErrorStatus("str")).toBeNull();
    expect(extractErrorStatus({ status: Number.NaN, httpStatus: 429 })).toBe(429);
    expect(extractErrorStatus({ status: 503 })).toBe(503);
    expect(extractErrorCode(null)).toBeNull();
    expect(extractErrorCode({ code: 123 })).toBeNull();
    expect(extractErrorMessage("raw")).toBe("raw");

    expect(isTokenRevokedError({ code: "TOKEN_REVOKED" })).toBe(true);
    expect(isSessionExpiredError({ code: "TOKEN_REVOKED", status: 401 })).toBe(false);
    expect(isSessionExpiredError({ code: "SESSION_EXPIRED" })).toBe(true);
    expect(isSessionExpiredError({ status: 401 })).toBe(true);
    expect(isPayloadTooLargeError({ status: 413 })).toBe(true);
    expect(isPayloadTooLargeError({ code: "PAYLOAD_TOO_LARGE" })).toBe(true);
    expect(isValidationBadRequestError({ status: 400 })).toBe(true);
    expect(isValidationBadRequestError({ code: "VALIDATION_ERROR" })).toBe(true);
    expect(isQuotaExceededError(Object.assign(new Error("q"), { name: "QuotaExceededError" }))).toBe(true);

    const abortErr = Object.assign(new Error("stop"), { name: "AbortError" });
    const timeoutErr = Object.assign(new Error("slow"), { name: "TimeoutError" });
    expect(isTimeoutOrAbortError(abortErr)).toBe(true);
    expect(isTimeoutOrAbortError(timeoutErr)).toBe(true);
    expect(isTimeoutOrAbortError({ name: "AbortError" })).toBe(false);
    expect(isTimeoutOrAbortError(new Error("request aborted"))).toBe(true);
    expect(isTimeoutOrAbortError(new Error("other"))).toBe(false);

    expect(computePushBackoffMs(1)).toBe(1_000);
    expect(computePushBackoffMs(20)).toBe(30_000);
    expect(new UnknownSyncEntityTypeError("t", "id").entityType).toBe("t");

    expect(buildSearchDocInputFromRecord({ id: "d1" })).toBeNull();
    expect(buildSearchDocInputFromRecord({ id: "d1", spaceId: "s1", visibility: "system_hidden" })).toBeNull();
    expect(buildSearchDocInputFromRecord({ id: "d1", spaceId: "s1", trashedAt: "2026-12-01" })).toBeNull();
    const sDoc = buildSearchDocInputFromRecord({
      id: "d1",
      spaceId: "s1",
      trashedAt: "",
      contentMarkdown: "# Heading",
      tags: ["ok", 42],
    });
    expect(sDoc?.contentText).toContain("Heading");
    expect(sDoc?.tags).toEqual(["ok"]);

    const drift = extractBucketDrift(
      [
        { entityType: "document", bucket: 2, count: 1, hashHiSum: 1, hashLoSum: 1 },
        { entityType: "document", bucket: 0, count: 1, hashHiSum: 2, hashLoSum: 3 },
      ],
      [
        { entityType: "document", bucket: 2, count: 1, hashHiSum: 1, hashLoSum: 1 },
        { entityType: "document", bucket: 1, count: 1, hashHiSum: 9, hashLoSum: 9 },
      ],
    );
    expect(drift.get("document")).toEqual([0, 1]);

    expect(resolveInitialOnline(false)).toBe(false);
    expect(resolveInitialOnline(true)).toBe(true);
    expect(createInitialMeta().lastSeq).toBe(0);

    const ctx = createEngineContext(
      {
        namespace: "ns_hlp",
        outboxStore: new MemoryOutboxStore("ns_hlp"),
        replicaStore: new MemoryReplicaStore("ns_hlp"),
        transport: {
          push: () => Promise.reject(new Error("unused")),
          pull: () => Promise.reject(new Error("unused")),
          checksums: () => Promise.reject(new Error("unused")),
          uploadBlobChunk: () => Promise.reject(new Error("unused")),
          getOversizeEntity: () => Promise.reject(new Error("unused")),
          uploadAttachment: () => Promise.reject(new Error("unused")),
        },
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    const snap1 = buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state);
    const snap2 = buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state);
    expect(snap2).toBe(snap1);
    ctx.state.cachedCounts.pendingBlobCount = 2;
    const snap3 = buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state);
    expect(snap3).not.toBe(snap1);

    const expectRejectedMessage = async (promise: Promise<unknown>, pattern: RegExp | string) => {
      let caught: unknown = null;
      try {
        await promise;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      const msg = caught instanceof Error ? caught.message : "";
      if (typeof pattern === "string") expect(msg).toContain(pattern);
      else expect(msg).toMatch(pattern);
    };

    const abortedStop = new AbortController();
    abortedStop.abort("str reason");
    await expectRejectedMessage(
      callWithEngineTimeout(abortedStop.signal, new AbortController().signal, 100, () => Promise.resolve(1)),
      "SyncEngine stopped",
    );

    const abortedOnline = new AbortController();
    abortedOnline.abort(new Error("went offline err"));
    await expectRejectedMessage(
      callWithEngineTimeout(new AbortController().signal, abortedOnline.signal, 100, () => Promise.resolve(1)),
      "went offline err",
    );

    const origAnyDesc = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    const origTimeoutDesc = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
    try {
      const ok = await callWithEngineTimeout(
        new AbortController().signal,
        new AbortController().signal,
        100,
        () => Promise.resolve(42),
      );
      expect(ok).toBe(42);
      await expectRejectedMessage(
        callWithEngineTimeout(
          new AbortController().signal,
          new AbortController().signal,
          15,
          () => new Promise(() => undefined),
        ),
        /timed out/i,
      );
      Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true });
      expect(
        await callWithEngineTimeout(
          new AbortController().signal,
          new AbortController().signal,
          100,
          () => Promise.resolve(7),
        ),
      ).toBe(7);
    } finally {
      if (origAnyDesc) Object.defineProperty(AbortSignal, "any", origAnyDesc);
      if (origTimeoutDesc) Object.defineProperty(AbortSignal, "timeout", origTimeoutDesc);
    }

    // Protocol mismatch, workspaceSchemaVersion, search defaults, and navigator fallback branches.
    expect(isProtocolVersionMismatchError({ code: "PROTOCOL_VERSION_MISMATCH" })).toBe(true);
    expect(isProtocolVersionMismatchError({ status: 426 })).toBe(true);
    expect(isProtocolVersionMismatchError({ details: { error: { code: "PROTOCOL_VERSION_MISMATCH" } } })).toBe(true);
    expect(isProtocolVersionMismatchError({ details: { code: "PROTOCOL_VERSION_MISMATCH" } })).toBe(true);
    expect(isProtocolVersionMismatchError({ details: { code: "OTHER" } })).toBe(false);
    expect(isProtocolVersionMismatchError({ details: null })).toBe(false);
    expect(isProtocolVersionMismatchError(null)).toBe(false);

    expect(validateWorkspaceSchemaVersion(undefined, 2)).toBeNull();
    expect(validateWorkspaceSchemaVersion("bad", 2)).toContain("bad");
    expect(validateWorkspaceSchemaVersion(1.5, 2)).toContain("1.5");
    expect(validateWorkspaceSchemaVersion(-1, 2)).toContain("-1");
    expect(validateWorkspaceSchemaVersion(1, 2)).toContain("regressed");
    expect(validateWorkspaceSchemaVersion(2, 2)).toBeNull();

    await blockEngineForProtocolVersionMismatch(ctx, "push", { details: { protocolVersion: 2 } });
    expect(ctx.state.protocolMismatchReport?.namespaces[0]?.detectedProtocolVersion).toBe(2);
    await blockEngineForProtocolVersionMismatch(ctx, "push", { details: { protocolVersion: 0 } });
    expect(ctx.state.protocolMismatchReport?.namespaces[0]?.detectedProtocolVersion).toBeNull();
    await blockEngineForProtocolVersionMismatch(ctx, "push", { details: { protocolVersion: 1.5 } });
    expect(ctx.state.protocolMismatchReport?.namespaces[0]?.detectedProtocolVersion).toBeNull();
    await blockEngineForProtocolVersionMismatch(ctx, "push", "plain string");
    expect(ctx.state.protocolMismatchReport?.namespaces[0]?.detectedProtocolVersion).toBeNull();
    expect(ctx.state.protocolMismatchReport?.expectedProtocolVersion).toBe(LOCAL_SYNC_STORAGE_VERSION);

    await blockEngineForProtocolVersionMismatch(
      ctx,
      "push",
      "Server workspaceSchemaVersion regressed (3 -> 2)",
      "workspace_schema_regression",
      { expectedWorkspaceSchemaVersion: 3, actualWorkspaceSchemaVersion: 2 },
    );
    expect(ctx.state.blockedReason).toBe("workspace_schema_regression");
    expect(ctx.state.protocolMismatchReport?.expectedProtocolVersion).toBeNull();
    expect(ctx.state.protocolMismatchReport?.expectedWorkspaceSchemaVersion).toBe(3);
    expect(ctx.state.protocolMismatchReport?.actualWorkspaceSchemaVersion).toBe(2);
    expect(ctx.state.protocolMismatchReport?.namespaces[0]?.detectedProtocolVersion).toBeNull();

    await blockEngineForProtocolVersionMismatch(
      ctx,
      "pull",
      "Invalid workspaceSchemaVersion",
      "workspace_schema_regression",
      { expectedWorkspaceSchemaVersion: 3, actualWorkspaceSchemaVersion: "bad" },
    );
    expect(ctx.state.protocolMismatchReport?.actualWorkspaceSchemaVersion).toBe("bad");

    await blockEngineForProtocolVersionMismatch(
      ctx,
      "pull",
      "Invalid workspaceSchemaVersion",
      "workspace_schema_regression",
      { expectedWorkspaceSchemaVersion: null, actualWorkspaceSchemaVersion: { nested: true } },
    );
    expect(ctx.state.protocolMismatchReport?.actualWorkspaceSchemaVersion).toBe("{\"nested\":true}");

    await blockEngineForProtocolVersionMismatch(
      ctx,
      "pull",
      "Invalid workspaceSchemaVersion",
      "workspace_schema_regression",
    );
    expect(ctx.state.protocolMismatchReport?.expectedWorkspaceSchemaVersion).toBeNull();
    expect(ctx.state.protocolMismatchReport?.actualWorkspaceSchemaVersion).toBeNull();

    const fullDoc = buildSearchDocInputFromRecord({
      id: "d2",
      spaceId: "s2",
      title: "Titled",
      updatedAt: "2026-12-20T00:00:00.000Z",
      contentText: "Body",
    });
    expect(fullDoc?.title).toBe("Titled");
    expect(fullDoc?.updatedAt).toBe("2026-12-20T00:00:00.000Z");
    const defaultDoc = buildSearchDocInputFromRecord({ id: "d3", spaceId: "s3" });
    expect(defaultDoc?.title).toBe("");
    expect(defaultDoc?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    try {
      Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
      expect(resolveInitialOnline(undefined)).toBe(false);
      Object.defineProperty(globalThis, "navigator", { value: undefined, configurable: true });
      expect(resolveInitialOnline(undefined)).toBe(true);
    } finally {
      if (origNavDesc) Object.defineProperty(globalThis, "navigator", origNavDesc);
    }
  });
});
