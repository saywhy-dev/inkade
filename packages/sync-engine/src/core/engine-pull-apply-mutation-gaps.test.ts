import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type DocumentRecord,
} from "@inkade/core";
import { hydratePullEntries } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const NOW_ISO = "2026-12-20T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_epa_gaps");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_1 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB1");
const NODE_1 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FC1");
const NODE_ORPHAN = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FC2");
const TASK_1 = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FD1");

function makeDoc(id: typeof DOC_1, overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id,
    workspaceId: WS_ID,
    spaceId: SPC_A,
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: "Doc Title",
    icon: null,
    docStatus: null,
    slug: "doc-title",
    dailyDate: null,
    excerpt: "Doc excerpt",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    contentMarkdown: "Body text",
    contentText: "Body text",
    ...overrides,
  };
}

function makeCtx(replica: MemoryReplicaStore): EngineRuntimeContext {
  return {
    clientId: "cli_epa_gaps",
    replicaStore: replica,
    outboxStore: new MemoryOutboxStore("ns_epa_gaps_outbox"),
    transport: {
      getOversizeEntity: () => Promise.reject(new Error("unused")),
    },
    state: { phase: "idle", lastError: null, quotaDegradedLevel: 0 },
    now: () => 10_000,
    nowIso: () => NOW_ISO,
    callWithTimeout: <T>(fn: (signal: AbortSignal) => Promise<T>) => fn(new AbortController().signal),
    serializeOutboxOp: <T>(fn: () => Promise<T>) => fn(),
    recordDiagnostic: () => Promise.resolve(),
    refreshState: () => Promise.resolve(),
  } as unknown as EngineRuntimeContext;
}

describe("engine-pull-apply mutation gaps", () => {
  test("equal syncSeq delete applies instead of skipping as stale", async () => {
    const replica = new MemoryReplicaStore("ns_epa_eq_del");
    await replica.applyEntriesMonotonic([
      {
        key: `document:${DOC_1}`,
        entityType: "document",
        entityId: DOC_1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        syncSeq: 10,
        version: 1,
        updatedAt: NOW_ISO,
        data: makeDoc(DOC_1),
      },
    ]);

    const batch = await hydratePullEntries(makeCtx(replica), [
      {
        entityType: "document",
        entityId: DOC_1,
        op: "del",
        syncSeq: 10,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
      },
    ]);
    expect(batch.deletes).toEqual([{ entityType: "document", entityId: DOC_1 }]);
    expect(batch.searchDeletes).toEqual([DOC_1]);
  });

  test("deleting non-outline entity does not trigger outline re-aggregation while deleting outline_node does", async () => {
    const replica = new MemoryReplicaStore("ns_epa_del_outline");
    await replica.applyEntriesMonotonic([
      {
        key: `document:${DOC_1}`,
        entityType: "document",
        entityId: DOC_1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        syncSeq: 1,
        version: 1,
        updatedAt: NOW_ISO,
        data: makeDoc(DOC_1, { kind: "outline", title: "Outline Doc" }),
      },
      {
        key: `task:${TASK_1}`,
        entityType: "task",
        entityId: TASK_1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        syncSeq: 2,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: TASK_1, documentId: DOC_1, title: "Task" },
      },
      {
        key: `outline_node:${NODE_1}`,
        entityType: "outline_node",
        entityId: NODE_1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        syncSeq: 3,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: NODE_1, documentId: DOC_1, contentText: "Bullet", orderKey: "a0", deletedAt: null },
      },
    ]);

    const taskOnlyBatch = await hydratePullEntries(makeCtx(replica), [
      {
        entityType: "task",
        entityId: TASK_1,
        op: "del",
        syncSeq: 4,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
      },
    ]);
    expect(taskOnlyBatch.deletes).toEqual([{ entityType: "task", entityId: TASK_1 }]);
    expect(taskOnlyBatch.searchUpserts).toEqual([]);

    const nodeBatch = await hydratePullEntries(makeCtx(replica), [
      {
        entityType: "outline_node",
        entityId: NODE_1,
        op: "del",
        syncSeq: 5,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
      },
    ]);
    expect(nodeBatch.searchUpserts.some((d) => d.id === DOC_1)).toBe(true);
  });

  test("put with null data and non-string updatedAt falls back to nowIso", async () => {
    const replica = new MemoryReplicaStore("ns_epa_null_data");
    const batch = await hydratePullEntries(makeCtx(replica), [
      {
        entityType: "task",
        entityId: "tsk_null",
        op: "put",
        syncSeq: 1,
        spaceId: SPC_A,
        scopeRootType: "space",
        scopeRootId: SPC_A,
        data: null,
      },
      {
        entityType: "task",
        entityId: "tsk_bad_ts",
        op: "put",
        syncSeq: 2,
        spaceId: SPC_A,
        scopeRootType: "space",
        scopeRootId: SPC_A,
        data: { id: "tsk_bad_ts", updatedAt: 12345 },
      },
    ]);
    expect(batch.puts.find((p) => p.entityId === "tsk_null")?.updatedAt).toBe(NOW_ISO);
    expect(batch.puts.find((p) => p.entityId === "tsk_bad_ts")?.updatedAt).toBe(NOW_ISO);
  });

  test("orphan outline_node without resolvable documentId is skipped during outline FTS aggregation", async () => {
    const replica = new MemoryReplicaStore("ns_epa_orphan_node");
    const batch = await hydratePullEntries(makeCtx(replica), [
      {
        entityType: "document",
        entityId: DOC_1,
        op: "put",
        syncSeq: 1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        data: makeDoc(DOC_1, { kind: "outline", title: "Outline" }),
      },
      {
        entityType: "outline_node",
        entityId: NODE_ORPHAN,
        op: "put",
        syncSeq: 2,
        spaceId: SPC_A,
        scopeRootType: "space",
        scopeRootId: SPC_A,
        data: { id: NODE_ORPHAN, contentText: "Orphan text" },
      },
    ]);
    expect(batch.puts).toHaveLength(2);
    expect(batch.searchUpserts.find((d) => d.id === DOC_1)?.contentText ?? "").not.toContain(
      "Orphan text",
    );
  });

  test("does not scan documents for daily placeholders when no daily docs are pulled", async () => {
    const replica = new MemoryReplicaStore("ns_epa_no_daily_scan");
    let listDocCalls = 0;
    const origList = replica.listEntities.bind(replica);
    replica.listEntities = (entityType, filter) => {
      if (entityType === "document") listDocCalls += 1;
      return origList(entityType, filter);
    };
    const batch = await hydratePullEntries(makeCtx(replica), [
      {
        entityType: "document",
        entityId: DOC_1,
        op: "put",
        syncSeq: 1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        data: makeDoc(DOC_1, { dailyDate: null }),
      },
    ]);
    expect(batch.puts).toHaveLength(1);
    expect(listDocCalls).toBe(0);
  });
});
