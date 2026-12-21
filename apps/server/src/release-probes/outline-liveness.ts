import {
  asDocumentId,
  asOutlineNodeId,
  createClientDeterministicId,
  createOrderKeyBetween,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  markdownToPlainText,
  OUTLINE_BATCH_MAX_OPS,
  OUTLINE_CONCURRENT_FIELDS,
  outlineBaselineFromNode,
  SYNC_JSON_BODY_MAX_BYTES,
  SYNC_OP_NAMES,
  type DocumentId,
  type OutlineBatchOp,
  type OutlineNode,
  type OutlineNodeId,
  type SyncOutlineBatchOperation,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { InkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  packPushBatch,
  SyncEngine,
  SyncEngineOperationError,
  type EntityDeleteRef,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncTransport,
} from "@inkade/sync-engine";

function makeOutlineEntityRecord(
  documentId: DocumentId,
  node: OutlineNode,
  updatedAt: string,
): StoredSyncEntity {
  return {
    key: `outline_node:${node.id}`,
    entityType: "outline_node",
    entityId: node.id,
    spaceId: DEFAULT_SPACE_IDS.research,
    scopeRootType: "document",
    scopeRootId: documentId,
    syncSeq: 0,
    version: null,
    updatedAt,
    data: node,
  };
}

interface ProbeOutlineDraftContext {
  readonly documentId: DocumentId;
  readonly nowIso: string;
  readonly nodesById: Map<OutlineNodeId, OutlineNode>;
  readonly baselineById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly dirtyPutIds: Set<OutlineNodeId>;
  readonly deleteIds: Set<OutlineNodeId>;
  readonly tempIdMap: Record<string, OutlineNodeId>;
  readonly lastOrderKeyByParent: Map<string, string>;
  readonly normalizedOps: SyncOutlineBatchOperation[];
}

function mapDraftNodeId(
  tempIdMap: Readonly<Record<string, OutlineNodeId>>,
  raw: string | null | undefined,
): OutlineNodeId | null {
  if (raw === undefined || raw === null) return null;
  return tempIdMap[raw] ?? asOutlineNodeId(raw);
}

function applyDraftCreateOp(
  ctx: ProbeOutlineDraftContext,
  rawOp: Extract<SyncOutlineBatchOperation, { readonly op: "create" }>,
): void {
  const nodeId = rawOp.id ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
  if (rawOp.tempId) ctx.tempIdMap[rawOp.tempId] = nodeId;
  const parentNodeId = mapDraftNodeId(ctx.tempIdMap, rawOp.parentNodeId);
  const parentKey = parentNodeId ?? "__root__";
  const orderKey =
    rawOp.explicitOrderKey ??
    rawOp.orderKey ??
    createOrderKeyBetween(ctx.lastOrderKeyByParent.get(parentKey) ?? null, null);
  ctx.lastOrderKeyByParent.set(parentKey, orderKey);
  const contentMarkdown = rawOp.contentMarkdown ?? "";
  const node: OutlineNode = {
    id: nodeId,
    documentId: ctx.documentId,
    parentNodeId,
    orderKey,
    contentMarkdown,
    contentText: markdownToPlainText(contentMarkdown),
    noteMarkdown: rawOp.noteMarkdown !== undefined ? rawOp.noteMarkdown : "",
    noteText: rawOp.noteMarkdown !== undefined ? markdownToPlainText(rawOp.noteMarkdown) : "",
    checked: rawOp.checked ?? null,
    collapsed: rawOp.collapsed ?? false,
    authorType: rawOp.authorType ?? "human",
    authorId: null,
    sourceBindingId: rawOp.sourceBindingId ?? null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: ctx.nowIso,
    updatedAt: ctx.nowIso,
    deletedAt: null,
  };
  ctx.nodesById.set(nodeId, node);
  ctx.dirtyPutIds.add(nodeId);
  ctx.deleteIds.delete(nodeId);
  ctx.normalizedOps.push({ ...rawOp, id: nodeId, parentNodeId, orderKey, explicitOrderKey: orderKey });
}

function applyDraftUpdateOp(
  ctx: ProbeOutlineDraftContext,
  rawOp: Extract<SyncOutlineBatchOperation, { readonly op: "update" }>,
): void {
  const nodeId = mapDraftNodeId(ctx.tempIdMap, rawOp.nodeId) ?? rawOp.nodeId;
  const prev = ctx.nodesById.get(nodeId);
  if (prev) {
    const nextContent = rawOp.contentMarkdown ?? prev.contentMarkdown;
    const nextNote = rawOp.noteMarkdown !== undefined ? rawOp.noteMarkdown : prev.noteMarkdown;
    ctx.nodesById.set(nodeId, {
      ...prev,
      contentMarkdown: nextContent,
      contentText: rawOp.contentMarkdown !== undefined ? markdownToPlainText(nextContent) : prev.contentText,
      ...(nextNote !== undefined
        ? { noteMarkdown: nextNote, noteText: markdownToPlainText(nextNote) }
        : {}),
      updatedAt: ctx.nowIso,
    });
    ctx.dirtyPutIds.add(nodeId);
  }
  const original = ctx.baselineById.get(nodeId) ?? prev;
  const baseline = original && rawOp.baseFields === undefined ? outlineBaselineFromNode(original) : undefined;
  if (baseline && prev && prev !== original) {
    const beforeEdit = outlineBaselineFromNode(prev);
    for (const field of OUTLINE_CONCURRENT_FIELDS) {
      if (rawOp[field] !== undefined) Object.assign(baseline.baseFields, { [field]: beforeEdit.baseFields[field] });
    }
  }
  ctx.normalizedOps.push({ ...baseline, ...rawOp, nodeId });
}

function buildOutlineDraftOps(
  documentId: DocumentId,
  existingNodes: readonly OutlineNode[],
  operations: readonly SyncOutlineBatchOperation[],
  nowIso: string,
): {
  readonly ops: OutlineBatchOp[];
  readonly puts: StoredSyncEntity[];
  readonly deletes: EntityDeleteRef[];
  readonly expectedNodes: OutlineNode[];
  readonly tempIdMap: Readonly<Record<string, OutlineNodeId>>;
} {
  const lastOrderKeyByParent = new Map<string, string>();
  for (const node of existingNodes) {
    const key = node.parentNodeId ?? "__root__";
    const prev = lastOrderKeyByParent.get(key);
    if (!prev || node.orderKey > prev) lastOrderKeyByParent.set(key, node.orderKey);
  }
  const ctx: ProbeOutlineDraftContext = {
    documentId,
    nowIso,
    nodesById: new Map(existingNodes.map((n) => [n.id, n])),
    baselineById: new Map(existingNodes.map((n) => [n.id, n])),
    dirtyPutIds: new Set(),
    deleteIds: new Set(),
    tempIdMap: {},
    lastOrderKeyByParent,
    normalizedOps: [],
  };
  for (const rawOp of operations) {
    if (rawOp.op === "create") applyDraftCreateOp(ctx, rawOp);
    else if (rawOp.op === "update") applyDraftUpdateOp(ctx, rawOp);
  }

  const puts: StoredSyncEntity[] = [];
  for (const putId of ctx.dirtyPutIds) {
    const node = ctx.nodesById.get(putId);
    if (node) puts.push(makeOutlineEntityRecord(documentId, node, nowIso));
  }
  const deletes: EntityDeleteRef[] = [...ctx.deleteIds].map((id) => ({
    entityType: "outline_node",
    entityId: id,
  }));
  const ops: OutlineBatchOp[] = [];
  for (let start = 0; start < ctx.normalizedOps.length; start += OUTLINE_BATCH_MAX_OPS) {
    ops.push({
      op: "outline.batch",
      entityId: documentId,
      operations: ctx.normalizedOps.slice(start, start + OUTLINE_BATCH_MAX_OPS),
    });
  }
  const expectedNodes = [...ctx.nodesById.values()]
    .filter((n) => n.deletedAt === null)
    .sort((a, b) => (a.orderKey !== b.orderKey ? a.orderKey.localeCompare(b.orderKey) : a.id.localeCompare(b.id)));
  return { ops, puts, deletes, expectedNodes, tempIdMap: ctx.tempIdMap };
}

function compareNodesByOrder(nodes: readonly OutlineNode[]): OutlineNode[] {
  return [...nodes]
    .filter((n) => n.deletedAt === null)
    .sort((a, b) => (a.orderKey !== b.orderKey ? a.orderKey.localeCompare(b.orderKey) : a.id.localeCompare(b.id)));
}

function nodesMatchExact(actual: readonly OutlineNode[], expected: readonly OutlineNode[]): boolean {
  const normActual = compareNodesByOrder(actual);
  const normExpected = compareNodesByOrder(expected);
  if (normActual.length !== normExpected.length) return false;
  for (let i = 0; i < normActual.length; i += 1) {
    const a = normActual[i];
    const e = normExpected[i];
    if (!a || !e) return false;
    if (
      a.id !== e.id ||
      a.parentNodeId !== e.parentNodeId ||
      a.orderKey !== e.orderKey ||
      a.contentMarkdown !== e.contentMarkdown ||
      (a.noteMarkdown ?? "") !== (e.noteMarkdown ?? "")
    ) {
      return false;
    }
  }
  return true;
}

async function createOutlineDoc(owner: InkadeClient, title: string): Promise<DocumentId> {
  const created = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title,
    contentMarkdown: "",
  });
  return created.id;
}

async function verifyOutline500And501(owner: InkadeClient, engine: SyncEngine): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const doc500 = await createOutlineDoc(owner, "R2 Outline 500");
  const ops500: SyncOutlineBatchOperation[] = Array.from({ length: OUTLINE_BATCH_MAX_OPS }, (_, i) => ({
    op: "create" as const,
    tempId: i === 0 ? "tmp_500_root" : undefined,
    parentNodeId: i === 1 ? "tmp_500_root" : null,
    contentMarkdown: `n500-${i}`,
  }));
  const draft500 = buildOutlineDraftOps(doc500, [], ops500, nowIso);
  if (draft500.ops.length !== 1) return false;
  await engine.enqueueMutationGroupWithProjection({
    ops: draft500.ops,
    atomicity: "outline_sequence",
    projection: { puts: draft500.puts, deletes: draft500.deletes },
  });
  await engine.syncNow();
  const remote500 = await owner.outlineNodes.list(doc500);
  if (!nodesMatchExact(remote500, draft500.expectedNodes)) return false;

  // 501 ops with cross-page tempId reference and cross-page multi-field baseline preservation
  const doc501 = await createOutlineDoc(owner, "R2 Outline 501");
  const existingNode = await owner.outlineNodes.create({
    documentId: doc501,
    contentMarkdown: "base-content",
    noteMarkdown: "base-note",
  });
  const ops501: SyncOutlineBatchOperation[] = [
    { op: "create", tempId: "tmp_501_root", parentNodeId: null, contentMarkdown: "root-initial" },
    { op: "update", nodeId: asOutlineNodeId(existingNode.id), contentMarkdown: "updated-content" },
    ...Array.from({ length: OUTLINE_BATCH_MAX_OPS - 2 }, (_, i) => ({
      op: "create" as const,
      parentNodeId: null,
      contentMarkdown: `n501-${i}`,
    })),
    { op: "update", nodeId: asOutlineNodeId("tmp_501_root"), contentMarkdown: "root-cross-page" },
    { op: "update", nodeId: asOutlineNodeId(existingNode.id), noteMarkdown: "updated-note" },
  ];
  const draft501 = buildOutlineDraftOps(doc501, [existingNode], ops501, nowIso);
  if (draft501.ops.length !== 2) return false;
  const enqueued501 = await engine.enqueueMutationGroupWithProjection({
    ops: draft501.ops,
    atomicity: "outline_sequence",
    projection: { puts: draft501.puts, deletes: draft501.deletes },
  });
  if (enqueued501.records.length !== 2) return false;
  if (enqueued501.records[1]?.dependsOn[0] !== enqueued501.records[0]?.mutationId) return false;
  await engine.syncNow();
  const remote501 = await owner.outlineNodes.list(doc501);
  if (!nodesMatchExact(remote501, draft501.expectedNodes)) return false;
  const updatedExisting = remote501.find((n) => n.id === existingNode.id);
  const updatedTempRoot = remote501.find((n) => n.id === draft501.tempIdMap["tmp_501_root"]);
  return (
    updatedExisting?.contentMarkdown === "updated-content" &&
    updatedExisting.noteMarkdown === "updated-note" &&
    updatedTempRoot?.contentMarkdown === "root-cross-page"
  );
}

async function verifySingleOpOverflowClean(
  owner: InkadeClient,
  engine: SyncEngine,
  outbox: MemoryOutboxStore,
  replica: MemoryReplicaStore,
): Promise<boolean> {
  const docId = await createOutlineDoc(owner, "R2 Single Op Overflow");
  const validNodeId = asOutlineNodeId(createClientDeterministicId(ID_PREFIXES.outlineNode));
  const hugeNodeId = asOutlineNodeId(createClientDeterministicId(ID_PREFIXES.outlineNode));
  const hugeContent = "x".repeat(SYNC_JSON_BODY_MAX_BYTES + 1_024);
  const rawOps: OutlineBatchOp[] = [
    {
      op: "outline.batch",
      entityId: docId,
      operations: [
        { op: "create", id: validNodeId, parentNodeId: null, contentMarkdown: "keep-clean" },
        { op: "create", id: hugeNodeId, parentNodeId: null, contentMarkdown: hugeContent },
      ],
    },
  ];
  const beforeMutations = (await outbox.listMutations()).length;
  const beforeReplica = await replica.getEntity("outline_node", validNodeId);
  let rejectedCleanly = false;
  try {
    await engine.enqueueMutationGroupWithProjection({
      ops: rawOps,
      atomicity: "outline_sequence",
      projection: {
        puts: [
          makeOutlineEntityRecord(
            docId,
            {
              id: validNodeId,
              documentId: docId,
              parentNodeId: null,
              orderKey: "a0",
              contentMarkdown: "keep-clean",
              contentText: "keep-clean",
              noteMarkdown: "",
              noteText: "",
              checked: null,
              collapsed: false,
              authorType: "human",
              authorId: null,
              sourceBindingId: null,
              mirrorOfNodeId: null,
              mirrorCount: null,
              rolledOverToDocId: null,
              embeddedEntity: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              deletedAt: null,
            },
            new Date().toISOString(),
          ),
        ],
      },
    });
  } catch (err) {
    rejectedCleanly = err instanceof SyncEngineOperationError && err.code === "PAYLOAD_TOO_LARGE";
  }
  const afterMutations = (await outbox.listMutations()).length;
  const afterReplica = await replica.getEntity("outline_node", validNodeId);
  const inputPreserved =
    rawOps[0]?.operations[1]?.op === "create" &&
    rawOps[0].operations[1].contentMarkdown === hugeContent;
  return (
    rejectedCleanly &&
    beforeMutations === afterMutations &&
    beforeReplica === null &&
    afterReplica === null &&
    inputPreserved
  );
}

async function verifyAtomicGroupPreserved(
  owner: InkadeClient,
  engine: SyncEngine,
  outbox: MemoryOutboxStore,
): Promise<boolean> {
  const docA = await createOutlineDoc(owner, "R2 Atomic A");
  const docB = await createOutlineDoc(owner, "R2 Atomic B");
  const beforeCount = (await outbox.listMutations()).length;
  let overflowRejected = false;
  try {
    await engine.enqueueMutationGroup(
      [
        {
          op: "prose.patch",
          documentId: docA,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "a".repeat(280 * 1024),
          referencedAttachmentIds: [],
        },
        {
          op: "prose.patch",
          documentId: docB,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "b".repeat(280 * 1024),
          referencedAttachmentIds: [],
        },
      ],
      "grp_r2_over_limit",
    );
  } catch (err) {
    overflowRejected = err instanceof SyncEngineOperationError && err.code === "PAYLOAD_TOO_LARGE";
  }
  const afterOverflowCount = (await outbox.listMutations()).length;
  if (!overflowRejected || afterOverflowCount !== beforeCount) return false;

  // Positive control: small atomic group stays together and settles on the real server.
  const taskA = createClientDeterministicId(ID_PREFIXES.task);
  const taskB = createClientDeterministicId(ID_PREFIXES.task);
  const groupRecords = await engine.enqueueMutationGroup(
    [
      {
        op: "object.upsert",
        entityType: "task",
        entityId: taskA,
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "R2 Atomic Task A" },
      },
      {
        op: "object.upsert",
        entityType: "task",
        entityId: taskB,
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "R2 Atomic Task B" },
      },
    ],
    "grp_r2_valid",
  );
  const packed = packPushBatch(groupRecords, { now: Date.now() });
  if (packed.length !== 2 || packed.some((r) => r.groupId !== "grp_r2_valid")) return false;
  await engine.syncNow();
  const [readA, readB] = await Promise.all([owner.tasks.get(taskA), owner.tasks.get(taskB)]);
  return readA.title === "R2 Atomic Task A" && readB.title === "R2 Atomic Task B";
}

async function verifyMidChunkAndInboxNotStarved(
  owner: InkadeClient,
  baseTransport: SyncTransport,
): Promise<{ readonly midChunkFailureRecovers: boolean; readonly inboxNotStarved: boolean }> {
  let virtualNow = Date.now();
  let transientFailuresRemaining = 1;
  let outlinePushCalls = 0;

  const outbox = new MemoryOutboxStore("ns_r2_mid_inbox");
  const replica = new MemoryReplicaStore("ns_r2_mid_inbox");

  const transport: SyncTransport = {
    ...baseTransport,
    push: (req, options) => {
      const hasOutline = req.mutations.some((m) => m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch);
      if (hasOutline) {
        outlinePushCalls += 1;
        if (outlinePushCalls === 2 && transientFailuresRemaining > 0) {
          transientFailuresRemaining -= 1;
          return Promise.reject(new Error("simulated transient chunk drop"));
        }
      }
      return baseTransport.push(req, options);
    },
  };
  const engine = new SyncEngine({
    namespace: "ns_r2_mid_inbox",
    outboxStore: outbox,
    replicaStore: replica,
    transport,
    initialOnline: true,
    now: () => virtualNow,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });
  await engine.start();
  await engine.syncNow();
  try {
    const docId = await createOutlineDoc(owner, "R2 Mid Chunk");
    const ops502: SyncOutlineBatchOperation[] = Array.from(
      { length: OUTLINE_BATCH_MAX_OPS + 2 },
      (_, i) => ({
        op: "create" as const,
        parentNodeId: null,
        contentMarkdown: `mc-${i}`,
      }),
    );
    const draft502 = buildOutlineDraftOps(docId, [], ops502, new Date(virtualNow).toISOString());
    if (draft502.ops.length !== 2) {
      return { midChunkFailureRecovers: false, inboxNotStarved: false };
    }
    await engine.enqueueMutationGroupWithProjection({
      ops: draft502.ops,
      atomicity: "outline_sequence",
      projection: { puts: draft502.puts, deletes: draft502.deletes },
    });

    // Inject a legacy oversized atomic group right alongside the failing outline chunk.
    const legacyDocA = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const legacyDocB = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const legacyTs = new Date(virtualNow).toISOString();
    const legacyRows: OutboxMutationRecord[] = [
      {
        mutationId: "mut_r2_legacy_over_1",
        clientId: engine.getState().clientId,
        clientSeq: await outbox.nextClientSeq(),
        partitionKey: `doc:${legacyDocA}`,
        groupId: "grp_r2_legacy_over",
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: legacyDocA,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "z".repeat(280 * 1024),
          referencedAttachmentIds: [],
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: legacyTs,
        updatedAt: legacyTs,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      },
      {
        mutationId: "mut_r2_legacy_over_2",
        clientId: engine.getState().clientId,
        clientSeq: await outbox.nextClientSeq(),
        partitionKey: `doc:${legacyDocB}`,
        groupId: "grp_r2_legacy_over",
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: legacyDocB,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "w".repeat(280 * 1024),
          referencedAttachmentIds: [],
        },
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: legacyTs,
        updatedAt: legacyTs,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      },
    ];
    for (const row of legacyRows) await outbox.enqueue(row);

    // First sync: chunk 1 commits, chunk 2 hits transient error (stays pending with backoff).
    await engine.syncNow().catch(() => undefined);
    const afterFirstFailNodes = await owner.outlineNodes.list(docId);
    const midChunkPending = (await outbox.listMutations()).some((m) => m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch && m.status === "pending");

    // While outline chunk 2 is in backoff and legacy oversized group exists, enqueue an independent inbox doc.
    const inboxDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: inboxDocId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "R2 Independent Inbox",
        contentMarkdown: "Never starved",
        tags: [],
        pinned: false,
      },
    });
    await engine.syncNow();
    const inboxReadBack = await owner.documents.get(inboxDocId);
    const deadLetters = await outbox.listDeadLetters();
    const dlOver = deadLetters.find((d) => d.mutationId === "mut_r2_legacy_over_1");
    const dlPreview = dlOver ? await engine.previewDiscardDeadLetter(dlOver.mutationId) : null;
    const inboxNotStarved =
      inboxReadBack.contentMarkdown === "Never starved" &&
      dlOver?.errorCode === "PAYLOAD_TOO_LARGE" &&
      dlOver.retryable === false &&
      dlPreview?.isAtomicGroup === true &&
      dlPreview.totalCount === 2;

    // Advance past retry backoff and finish outline chunk 2 cleanly.
    virtualNow += 5_000;
    await engine.syncNow();
    const finalNodes = await owner.outlineNodes.list(docId);
    const remainingOutline = (await outbox.listMutations()).filter((m) => m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch);
    const midChunkFailureRecovers =
      afterFirstFailNodes.length === OUTLINE_BATCH_MAX_OPS &&
      midChunkPending &&
      remainingOutline.length === 0 &&
      nodesMatchExact(finalNodes, draft502.expectedNodes) &&
      outlinePushCalls === 3;

    // Ensure non-empty manifest guard sanity check stays aligned with current server
    if (ENTITY_TYPE_MANIFEST_HASH.length === 0) return { midChunkFailureRecovers: false, inboxNotStarved: false };
    return { midChunkFailureRecovers, inboxNotStarved };
  } finally {
    await engine.stop();
  }
}

export async function verifyOutlineLiveness(owner: InkadeClient) {
  const baseTransport = createSdkSyncTransport(owner);
  const outbox = new MemoryOutboxStore("ns_r2_outline_probe");
  const replica = new MemoryReplicaStore("ns_r2_outline_probe");
  const engine = new SyncEngine({
    namespace: "ns_r2_outline_probe",
    outboxStore: outbox,
    replicaStore: replica,
    transport: baseTransport,
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });
  await engine.start();
  await engine.syncNow();
  try {
    const outline500And501 = await verifyOutline500And501(owner, engine);
    const singleOpOverflowClean = await verifySingleOpOverflowClean(owner, engine, outbox, replica);
    const atomicGroupPreserved = await verifyAtomicGroupPreserved(owner, engine, outbox);
    const { midChunkFailureRecovers, inboxNotStarved } = await verifyMidChunkAndInboxNotStarved(
      owner,
      baseTransport,
    );
    return {
      control: true,
      surface: "http + sync-engine + sdk-outline",
      checks: {
        outline500And501,
        singleOpOverflowClean,
        atomicGroupPreserved,
        midChunkFailureRecovers,
        inboxNotStarved,
      },
    };
  } finally {
    await engine.stop();
  }
}
