import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import { MemoryReplicaStore, type StoredSyncEntity } from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { hydrateQueryClientFromReplica } from "./replica-hydrate.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";

const SPACE_ID = asSpaceId("spc_research");

function makeDoc(title: string, version: number): DocumentRecord {
  return {
    id: asDocumentId("doc_hydrate_strict"),
    workspaceId: asWorkspaceId("ws_hydrate"),
    spaceId: SPACE_ID,
    kind: "article",
    title,
    slug: "hydrate-strict",
    dailyDate: null,
    contentMarkdown: "# body",
    contentText: "body",
    excerpt: "body",
    version,
    trashedAt: null,
    properties: null,
    tags: [],
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    updatedAt: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-09T09:00:00.000Z",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    trashGeneration: null,
  };
}

const OUTLINE_DOC_ID = asDocumentId("doc_hydrate_outline");
const DAILY_DATE = "2026-12-09";

function makeOutlineDoc(version: number, dailyDate: string | null): DocumentRecord {
  return {
    ...makeDoc("Outline Doc", version),
    id: OUTLINE_DOC_ID,
    kind: "outline",
    dailyDate,
    contentMarkdown: "",
    contentText: "",
  };
}

function makeNode(id: string, text: string, orderKey: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: OUTLINE_DOC_ID,
    parentNodeId: null,
    orderKey,
    contentMarkdown: text,
    contentText: text,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-12-09T09:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

function pulledDocEntity(doc: DocumentRecord, syncSeq: number): StoredSyncEntity {
  return {
    key: `document:${doc.id}`,
    entityType: "document",
    entityId: doc.id,
    spaceId: doc.spaceId,
    scopeRootType: "document",
    scopeRootId: doc.id,
    syncSeq,
    version: doc.version,
    updatedAt: doc.updatedAt,
    data: doc,
  };
}

function pulledNodeEntity(node: OutlineNode, syncSeq: number): StoredSyncEntity {
  return {
    key: `outline_node:${node.id}`,
    entityType: "outline_node",
    entityId: node.id,
    spaceId: SPACE_ID,
    scopeRootType: "document",
    scopeRootId: OUTLINE_DOC_ID,
    syncSeq,
    version: null,
    updatedAt: node.updatedAt,
    data: node,
  };
}

async function seedPulledOutline(options: {
  readonly version: number;
  readonly dailyDate?: string | null | undefined;
  readonly seq: number;
  readonly nodes: readonly OutlineNode[];
}): Promise<MemoryReplicaStore> {
  const store = new MemoryReplicaStore("hydrate-outline");
  const doc = makeOutlineDoc(options.version, options.dailyDate ?? null);
  await store.applyEntriesMonotonic([
    pulledDocEntity(doc, options.seq),
    ...options.nodes.map((node, index) => pulledNodeEntity(node, options.seq + index)),
  ]);
  return store;
}

describe("hydrateQueryClientFromReplica outline node-set freshness", () => {
  const NODE_A = makeNode("nod_a", "alpha", "a0");
  const NODE_B = makeNode("nod_b", "bravo", "a1");
  const NODE_C = makeNode("nod_c", "charlie", "a2");

  test("remote node deletion at an equal document version shrinks the cached outline", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), makeOutlineDoc(4, null));
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID), [NODE_A, NODE_B, NODE_C]);
    const store = await seedPulledOutline({ version: 4, seq: 12, nodes: [NODE_A, NODE_C] });

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(
      queryClient
        .getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID))
        ?.map((node) => node.id),
    ).toEqual([NODE_A.id, NODE_C.id]);
  });

  test("remote in-place node text edit at an equal document version replaces stale text", async () => {
    const queryClient = new QueryClient();
    const editedNode = makeNode("nod_b", "bravo (edited on another device)", "a1");
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), makeOutlineDoc(7, null));
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID), [NODE_A, NODE_B]);
    const store = await seedPulledOutline({ version: 7, seq: 21, nodes: [NODE_A, editedNode] });

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(
      queryClient
        .getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID))
        ?.map((node) => node.contentMarkdown),
    ).toEqual(["alpha", "bravo (edited on another device)"]);
  });

  test("an un-pulled optimistic replica never drops nodes from a fresher server outline", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), makeOutlineDoc(7, null));
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID), [NODE_A, NODE_B, NODE_C]);
    const store = new MemoryReplicaStore("hydrate-outline-optimistic");
    const doc = makeOutlineDoc(7, null);
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", OUTLINE_DOC_ID, doc, {
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: OUTLINE_DOC_ID,
        version: 7,
        updatedAt: doc.updatedAt,
      }),
      buildReplicaEntityRecord("outline_node", NODE_A.id, NODE_A, {
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: OUTLINE_DOC_ID,
        updatedAt: NODE_A.updatedAt,
      }),
    ]);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(
      queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID)),
    ).toHaveLength(3);
  });

  test("a bootstrapped replica wins at an equal version even when rows carry no server seq", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), makeOutlineDoc(6, null));
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID), [NODE_A, NODE_B]);
    const store = new MemoryReplicaStore("hydrate-outline-bootstrapped");
    const doc = makeOutlineDoc(6, null);
    await store.applyEntriesMonotonic(
      [
        buildReplicaEntityRecord("document", OUTLINE_DOC_ID, doc, {
          spaceId: SPACE_ID,
          scopeRootType: "document",
          scopeRootId: OUTLINE_DOC_ID,
          version: 6,
          updatedAt: doc.updatedAt,
        }),
        buildReplicaEntityRecord("outline_node", NODE_B.id, NODE_B, {
          spaceId: SPACE_ID,
          scopeRootType: "document",
          scopeRootId: OUTLINE_DOC_ID,
          updatedAt: NODE_B.updatedAt,
        }),
      ],
      undefined,
      { bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(
      queryClient
        .getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID))
        ?.map((node) => node.id),
    ).toEqual([NODE_B.id]);
  });

  test("a pull that explicitly reports the document as changed always wins", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), makeOutlineDoc(9, null));
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID), [NODE_A, NODE_B, NODE_C]);
    const store = await seedPulledOutline({ version: 9, seq: 30, nodes: [] });

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [OUTLINE_DOC_ID],
    });

    expect(
      queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID)),
    ).toEqual([]);
  });

  test("daily outline cache drops remotely deleted nodes at an equal version", async () => {
    const queryClient = new QueryClient();
    const doc = makeOutlineDoc(3, DAILY_DATE);
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), doc);
    queryClient.setQueryData(inkadeQueryKeys.dailyOutline(DAILY_DATE), {
      document: doc,
      nodes: [NODE_A, NODE_B],
      created: false,
    });
    const store = await seedPulledOutline({
      version: 3,
      dailyDate: DAILY_DATE,
      seq: 40,
      nodes: [NODE_A],
    });

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(
      queryClient.getQueryData<{ nodes: readonly OutlineNode[] }>(
        inkadeQueryKeys.dailyOutline(DAILY_DATE),
      )?.nodes.map((node) => node.id),
    ).toEqual([NODE_A.id]);
  });

  test("stale lower-version replica never rolls back a fresher REST outline write or resurrects a REST-deleted node", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(OUTLINE_DOC_ID), makeOutlineDoc(6, null));
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID), [NODE_A]);

    const newerTimestampNodeB: OutlineNode = {
      ...NODE_B,
      updatedAt: "2026-12-09T11:30:00.000Z",
    };
    const store = await seedPulledOutline({ version: 5, seq: 50, nodes: [NODE_A, newerTimestampNodeB] });

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    const hydrated = queryClient.getQueryData<readonly OutlineNode[]>(
      inkadeQueryKeys.outlineNodes(OUTLINE_DOC_ID),
    );
    expect(hydrated?.map((node) => node.id)).toEqual([NODE_A.id]);
  });
});

describe("hydrateQueryClientFromReplica daily outline content freshness", () => {
  test("an online sync tick applies a daily whose document version is unchanged but whose nodes changed", async () => {
    const queryClient = new QueryClient();
    const DAILY_DATE = "2026-12-14";
    const cachedNode = makeNode("nod_daily_a", "alpha", "a0");
    const editedNode = {
      ...makeNode("nod_daily_a", "alpha (edited on another device)", "a0"),
      updatedAt: "2026-12-09T11:00:00.000Z",
    };
    queryClient.setQueryData(inkadeQueryKeys.dailyOutline(DAILY_DATE), {
      document: makeOutlineDoc(9, DAILY_DATE),
      nodes: [cachedNode],
      created: false,
    });
    const store = await seedPulledOutline({
      version: 9,
      dailyDate: DAILY_DATE,
      seq: 31,
      nodes: [editedNode],
    });

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(
      queryClient
        .getQueryData<{ readonly nodes: readonly OutlineNode[] }>(
          inkadeQueryKeys.dailyOutline(DAILY_DATE),
        )
        ?.nodes.map((node) => node.contentMarkdown),
    ).toEqual(["alpha (edited on another device)"]);
  });
});
