import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asAuditLogId,
  asOutlineNodeId,
  asUserId,
  asWakeEventId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  isInkadeError,
  resolveScopeForWorkspaceRole,
  SYNC_MAX_PROTOCOL_VERSION,
  type AuditLogRecord,
  type InkadeEvent,
  type SyncMutationOp,
  type ThreadBindingId,
  type WakeEnvelope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { createDocsPacksHandlers } from "../mcp/handlers/docs-packs.ts";
import { createOutlineTaskHandlers } from "../mcp/handlers/outline-tasks.ts";
import {
  projectAuditLogForMcp,
  projectWakeEventForMcp,
} from "../mcp/projections-docs.ts";
import { isEventVisibleToScope } from "../realtime/scope-filter.ts";
import type { Principal } from "../types.ts";
import { observe } from "./helpers.ts";

function makeOwner(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: userId,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  if (raw.length === 0) return null;
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : null;
}

function readErrorCode(payload: Record<string, unknown> | null): string | undefined {
  if (!payload) return undefined;
  const err = payload.error;
  if (!isRecord(err)) return undefined;
  return typeof err.code === "string" ? err.code : undefined;
}

async function captureInkadeError(
  fn: () => Promise<unknown>,
): Promise<{ readonly code?: string; readonly status?: number; readonly details?: Record<string, unknown> }> {
  try {
    await fn();
    return {};
  } catch (err) {
    if (isInkadeError(err)) {
      return {
        code: err.code,
        status: err.httpStatus,
        ...(err.details ? { details: err.details } : {}),
      };
    }
    throw err;
  }
}

async function pushSyncOp(
  instance: ReturnType<typeof createInkadeApp>,
  token: string,
  partitionKey: string,
  op: SyncMutationOp,
) {
  const clientId = `cli_r8_${randomUUID().slice(0, 8)}`;
  const res = await instance.fetch(
    new Request("http://inkade.test/api/v1/sync/push", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        clientId,
        mutations: [
          {
            mutationId: `mut_r8_${randomUUID().slice(0, 8)}`,
            clientId,
            clientSeq: 1,
            partitionKey,
            createdAt: new Date().toISOString(),
            op,
          },
        ],
      }),
    }),
  );
  const body = parseJsonRecord(await res.text());
  const results = body && Array.isArray(body.results) ? body.results : [];
  const first: unknown = results[0];
  return isRecord(first) ? first : null;
}

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `entity-projection-r8-${randomUUID().slice(0, 8)}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    return await run(instance);
  } finally {
    await instance.shutdown();
  }
}

async function verifyOutlineKindRejectedAllThreeEntries(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
  ownerToken: string,
  outlineHandlers: ReturnType<typeof createOutlineTaskHandlers>,
): Promise<boolean> {
  const article = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R8 Article",
    contentMarkdown: "body",
  });
  const restRes = await instance.fetch(
    new Request("http://inkade.test/api/v1/outline-nodes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        documentId: article.id,
        parentNodeId: null,
        contentMarkdown: "reject rest",
      }),
    }),
  );
  const restErr = readErrorCode(parseJsonRecord(await restRes.text()));
  const mcpAppendErr = await captureInkadeError(() =>
    outlineHandlers.append_outline_node(
      owner,
      {
        documentId: article.id,
        parentNodeId: null,
        contentMarkdown: "reject mcp",
        checked: null,
        collapsed: false,
      },
      createExecutionContext({ transport: "mcp" }),
    ),
  );
  const mcpBatchErr = await captureInkadeError(() =>
    outlineHandlers.batch_mutate_outline(
      owner,
      {
        documentId: article.id,
        operations: [
          {
            op: "create",
            parentNodeId: null,
            contentMarkdown: "reject mcp batch",
            checked: null,
            collapsed: false,
          },
        ],
      },
      createExecutionContext({ transport: "mcp" }),
    ),
  );
  const syncRes = await pushSyncOp(instance, ownerToken, `doc:${article.id}`, {
    op: "outline.batch",
    entityId: article.id,
    operations: [
      {
        op: "create",
        id: asOutlineNodeId(createClientDeterministicId(ID_PREFIXES.outlineNode)),
        parentNodeId: null,
        contentMarkdown: "reject sync",
        checked: null,
        collapsed: false,
      },
    ],
  });
  const persisted = await instance.kernel.proseTree.listOutlineNodes(article.id);
  return (
    restRes.status === 400 &&
    restErr === "VALIDATION_ERROR" &&
    mcpAppendErr.status === 400 &&
    mcpAppendErr.code === "VALIDATION_ERROR" &&
    mcpBatchErr.status === 400 &&
    mcpBatchErr.code === "VALIDATION_ERROR" &&
    syncRes?.status === "rejected" &&
    syncRes.errorCode === "VALIDATION_ERROR" &&
    persisted.length === 0
  );
}

async function verifyOutlineCycleHandledConsistently(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
  ownerToken: string,
  outlineHandlers: ReturnType<typeof createOutlineTaskHandlers>,
): Promise<boolean> {
  const docA = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Cycle A",
    contentMarkdown: "",
  });
  const docB = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Cycle B",
    contentMarkdown: "",
  });
  const nodeA = await instance.services.outline.createNode(owner, {
    documentId: docA.id,
    parentNodeId: null,
    contentMarkdown: "A",
  });
  const childA = await instance.services.outline.createNode(owner, {
    documentId: docA.id,
    parentNodeId: nodeA.id,
    contentMarkdown: "A child",
  });
  const nodeB = await instance.services.outline.createNode(owner, {
    documentId: docB.id,
    parentNodeId: null,
    contentMarkdown: "B",
    mirrorOfNodeId: nodeA.id,
  });

  const restCycleRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/outline-nodes/${nodeA.id}/move`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parentNodeId: childA.id }),
    }),
  );
  const restCycleErr = readErrorCode(parseJsonRecord(await restCycleRes.text()));
  const mcpMirrorCycleErr = await captureInkadeError(() =>
    outlineHandlers.batch_mutate_outline(
      owner,
      {
        documentId: docA.id,
        operations: [{ op: "update", nodeId: nodeA.id, mirrorOfNodeId: nodeB.id }],
      },
      createExecutionContext({ transport: "mcp" }),
    ),
  );
  const syncMirrorCycle = await pushSyncOp(instance, ownerToken, `doc:${docA.id}`, {
    op: "outline.batch",
    entityId: docA.id,
    operations: [{ op: "update", nodeId: nodeA.id, mirrorOfNodeId: nodeB.id }],
  });
  const syncSelfParent = await pushSyncOp(instance, ownerToken, `doc:${docA.id}`, {
    op: "outline.batch",
    entityId: docA.id,
    operations: [{ op: "move", nodeId: nodeA.id, parentNodeId: nodeA.id }],
  });
  const syncAncestorCycle = await pushSyncOp(instance, ownerToken, `doc:${docA.id}`, {
    op: "outline.batch",
    entityId: docA.id,
    operations: [{ op: "move", nodeId: nodeA.id, parentNodeId: childA.id }],
  });
  const nodeAAfter = await instance.kernel.proseTree.getOutlineNodeById(docA.id, nodeA.id);
  const ancestorWarnings =
    syncAncestorCycle && Array.isArray(syncAncestorCycle.warnings)
      ? syncAncestorCycle.warnings
      : [];
  return (
    restCycleRes.status === 422 &&
    restCycleErr === "INVALID_PARENT_CYCLE" &&
    mcpMirrorCycleErr.status === 422 &&
    mcpMirrorCycleErr.code === "INVALID_PARENT_CYCLE" &&
    syncMirrorCycle?.status === "rejected" &&
    syncMirrorCycle.errorCode === "INVALID_PARENT_CYCLE" &&
    syncSelfParent?.status === "rejected" &&
    syncSelfParent.errorCode === "INVALID_PARENT_CYCLE" &&
    syncAncestorCycle?.status === "applied" &&
    ancestorWarnings.length > 0 &&
    nodeAAfter !== null &&
    nodeAAfter.parentNodeId === null &&
    nodeAAfter.mirrorOfNodeId === null
  );
}

async function verifyOutlineTrustTierSseAndRestoreParity(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
): Promise<{ readonly ok: boolean; readonly events: readonly InkadeEvent[] }> {
  const ownerOutline = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Trust Owner",
    contentMarkdown: "",
  });
  const clipOutline = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Trust Clip",
    contentMarkdown: "",
    sourceUrl: "https://example.com/clip",
  });
  const captured: InkadeEvent[] = [];
  const off = instance.sseHub.onPublish((ev) => {
    captured.push(ev);
  });
  try {
    await instance.services.outline.createNode(owner, {
      documentId: ownerOutline.id,
      parentNodeId: null,
      contentMarkdown: "owner node",
    });
    await instance.services.outline.createNode(owner, {
      documentId: clipOutline.id,
      parentNodeId: null,
      contentMarkdown: "clip node",
    });
  } finally {
    off();
  }
  const tierTok = await instance.services.token.createToken(owner, {
    name: `r8-tier-${randomUUID().slice(0, 8)}`,
    scope: {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      allowedTrustTiers: ["owner_authored"],
      includeDescendants: true,
      denyHardDelete: true,
    },
  });
  const tierPrincipal: Principal = {
    kind: "token",
    tokenId: tierTok.token.id,
    tokenName: tierTok.token.name,
    workspaceId: owner.workspaceId,
    scope: tierTok.token.scope,
    actorType: "agent",
    actorId: tierTok.token.id,
  };
  const spaces = await instance.kernel.workspaceAuth.listSpaces(owner.workspaceId, {
    includeArchived: true,
  });
  const outlineEvents = captured.filter(
    (ev) => ev.type === "entity.changed" && ev.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode,
  );
  const visible = outlineEvents.filter((ev) =>
    isEventVisibleToScope(ev, tierPrincipal.scope, spaces),
  );
  const ownerRev1 = await instance.kernel.proseTree.getRevision(ownerOutline.id, 1);
  const clipRev1 = await instance.kernel.proseTree.getRevision(clipOutline.id, 1);
  if (!ownerRev1 || !clipRev1) {
    return { ok: false, events: outlineEvents };
  }
  const restored = await instance.services.outline.restoreRevisionSnapshot(
    tierPrincipal,
    ownerOutline.id,
    ownerRev1.id,
  );
  const clipErr = await captureInkadeError(() =>
    instance.services.outline.restoreRevisionSnapshot(tierPrincipal, clipOutline.id, clipRev1.id),
  );
  const ok =
    visible.some((ev) => ev.documentId === ownerOutline.id && ev.trustTier === CONTENT_TRUST_TIERS.byKey.OwnerAuthored) &&
    !visible.some((ev) => ev.documentId === clipOutline.id) &&
    restored.document.id === ownerOutline.id &&
    clipErr.status === 404 &&
    clipErr.code === "NOT_FOUND";
  return { ok, events: outlineEvents };
}

async function verifyMetadataVersionConflictUniform(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
  ownerToken: string,
): Promise<boolean> {
  const article = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R8 Version Article",
    contentMarkdown: "# Section\nv1",
  });
  const articleV2 = await instance.services.document.updateDocument(owner, article.id, {
    contentMarkdown: "# Section\nv2",
  });
  const outline = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Version Outline",
    contentMarkdown: "",
  });
  await instance.services.outline.createNode(owner, {
    documentId: outline.id,
    parentNodeId: null,
    contentMarkdown: "n1",
  });
  const outlineV2 = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, outline.id);
  const outlineRev1 = await instance.kernel.proseTree.getRevision(outline.id, 1);
  if (!outlineV2 || !outlineRev1) return false;

  const restRestoreRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${article.id}/revisions/1/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1 }),
    }),
  );
  const restRestoreBody = parseJsonRecord(await restRestoreRes.text());
  const restErrObj = restRestoreBody && isRecord(restRestoreBody.error) ? restRestoreBody.error : null;
  const restDetails = restErrObj && isRecord(restErrObj.details) ? restErrObj.details : null;

  const outlineRestoreErr = await captureInkadeError(() =>
    instance.services.document.restoreRevision(owner, outline.id, 1, { expectedVersion: 1 }),
  );
  const snapRestoreErr = await captureInkadeError(() =>
    instance.services.outline.restoreRevisionSnapshot(owner, outline.id, outlineRev1.id, undefined, {
      expectedVersion: 1,
    }),
  );
  const syncLifecycleRes = await pushSyncOp(instance, ownerToken, `doc:${article.id}`, {
    op: "object.lifecycle",
    entityType: "document",
    entityId: article.id,
    transition: "trash",
    expectedVersion: 1,
  });
  const syncPatchRes = await pushSyncOp(instance, ownerToken, `doc:${article.id}`, {
    op: "object.patch",
    entityType: "document",
    entityId: article.id,
    patch: { title: "Stale Sync Patch" },
    expectedVersion: 1,
  });
  const patchConflict =
    syncPatchRes && isRecord(syncPatchRes.conflict) ? syncPatchRes.conflict : null;

  return (
    restRestoreRes.status === 409 &&
    readErrorCode(restRestoreBody) === "VERSION_CONFLICT" &&
    restDetails?.expectedVersion === 1 &&
    restDetails?.actualVersion === articleV2.version &&
    outlineRestoreErr.status === 409 &&
    outlineRestoreErr.code === "VERSION_CONFLICT" &&
    outlineRestoreErr.details?.expectedVersion === 1 &&
    outlineRestoreErr.details?.actualVersion === outlineV2.version &&
    snapRestoreErr.status === 409 &&
    snapRestoreErr.code === "VERSION_CONFLICT" &&
    snapRestoreErr.details?.expectedVersion === 1 &&
    snapRestoreErr.details?.actualVersion === outlineV2.version &&
    syncLifecycleRes?.status === "rejected" &&
    syncLifecycleRes.errorCode === "VERSION_CONFLICT" &&
    syncPatchRes?.status === "conflict" &&
    patchConflict?.reason === "metadata_version_conflict" &&
    patchConflict?.baseVersion === 1 &&
    patchConflict?.serverVersion === articleV2.version
  );
}

async function verifyRevisionDiffAndAuditParity(
  instance: ReturnType<typeof createInkadeApp>,
  owner: Principal,
  ownerToken: string,
  docsHandlers: ReturnType<typeof createDocsPacksHandlers>,
): Promise<boolean> {
  const article = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R8 Diff Article",
    contentMarkdown: "line1",
  });
  await instance.services.document.updateDocument(owner, article.id, {
    contentMarkdown: "line1\nline2",
  });
  const restArtDiffRes = await instance.fetch(
    new Request(`http://inkade.test/api/v1/documents/${article.id}/revisions/diff?from=1&to=2`),
  );
  const restArtDiffBody = parseJsonRecord(await restArtDiffRes.text());
  const restArtInner = restArtDiffBody && isRecord(restArtDiffBody.diff) ? restArtDiffBody.diff : null;
  const mcpArtDiffRes = await docsHandlers.inspect_document_revisions(
    owner,
    { documentId: article.id, limit: 20, fromVersion: 1, toVersion: 2 },
    createExecutionContext({ transport: "mcp" }),
  );
  const mcpArtOuter = isRecord(mcpArtDiffRes) && isRecord(mcpArtDiffRes.diff) ? mcpArtDiffRes.diff : null;
  const mcpArtInner = mcpArtOuter && isRecord(mcpArtOuter.diff) ? mcpArtOuter.diff : null;
  const artDiffOk =
    restArtDiffRes.status === 200 &&
    restArtInner?.additions === mcpArtInner?.additions &&
    restArtInner?.deletions === mcpArtInner?.deletions &&
    Array.isArray(restArtInner?.hunks) &&
    Array.isArray(mcpArtInner?.hunks) &&
    restArtInner.hunks.length === mcpArtInner.hunks.length;

  const fromDoc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Audit From",
    contentMarkdown: "",
  });
  const toDoc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Audit To",
    contentMarkdown: "",
  });
  const n1 = await instance.services.outline.createNode(owner, {
    documentId: fromDoc.id,
    parentNodeId: null,
    contentMarkdown: "item one",
    checked: false,
  });
  const n2 = await instance.services.outline.createNode(owner, {
    documentId: fromDoc.id,
    parentNodeId: null,
    contentMarkdown: "item two",
  });
  await instance.services.outline.updateNode(owner, n1.id, { contentMarkdown: "item one updated" }, fromDoc.id);
  await instance.services.outline.moveNode(owner, n1.id, { parentNodeId: n2.id }, fromDoc.id);
  await instance.services.outline.rolloverUncheckedNodes(owner, fromDoc.id, toDoc.id);
  await instance.services.outline.softDeleteNode(owner, n2.id, fromDoc.id);
  await instance.services.outline.batchMutate(owner, {
    documentId: toDoc.id,
    operations: [{ op: "create", parentNodeId: null, contentMarkdown: "batch item", checked: null, collapsed: false }],
  });
  const logs = await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 200 });
  const requiredActions = [
    "outline.append",
    "outline.update",
    "outline.move",
    "outline.rollover",
    "outline.delete",
    "outline.batch",
  ];
  const auditOk = requiredActions.every((action) => logs.some((log) => log.action === action));

  const renamedToDoc = await instance.services.document.updateDocument(owner, toDoc.id, {
    title: "R8 Audit To Renamed",
  });
  const restOutDiffRes = await instance.fetch(
    new Request(
      `http://inkade.test/api/v1/documents/${toDoc.id}/revisions/diff?from=1&to=${renamedToDoc.version}`,
    ),
  );
  const restOutDiffBody = parseJsonRecord(await restOutDiffRes.text());
  const restOutInner =
    restOutDiffBody && isRecord(restOutDiffBody.diff) ? restOutDiffBody.diff : null;
  const mcpOutDiffRes = await docsHandlers.inspect_document_revisions(
    owner,
    { documentId: toDoc.id, limit: 20, fromVersion: 1, toVersion: renamedToDoc.version },
    createExecutionContext({ transport: "mcp" }),
  );
  const mcpOutOuter =
    isRecord(mcpOutDiffRes) && isRecord(mcpOutDiffRes.diff) ? mcpOutDiffRes.diff : null;
  const mcpOutInner = mcpOutOuter && isRecord(mcpOutOuter.diff) ? mcpOutOuter.diff : null;
  const outlineDiffOk =
    restOutDiffRes.status === 200 &&
    typeof restOutInner?.additions === "number" &&
    restOutInner.additions > 0 &&
    restOutInner.additions === mcpOutInner?.additions &&
    restOutInner.deletions === mcpOutInner?.deletions &&
    Array.isArray(restOutInner.hunks) &&
    Array.isArray(mcpOutInner?.hunks) &&
    restOutInner.hunks.length === mcpOutInner.hunks.length;

  const srcDoc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Mirror Src",
    contentMarkdown: "",
  });
  const sibDoc = await instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "outline",
    title: "R8 Mirror Sib",
    contentMarkdown: "",
  });
  const srcNode = await instance.services.outline.createNode(owner, {
    documentId: srcDoc.id,
    parentNodeId: null,
    contentMarkdown: "before",
  });
  await instance.services.outline.createMirrorNode(owner, srcNode.id, {
    targetDocumentId: sibDoc.id,
    parentNodeId: null,
  });
  const auditBeforeIds = new Set(
    (await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 500 })).map((l) => l.id),
  );
  const seqBefore = (await instance.kernel.syncAudit.ensureWorkspaceState(owner.workspaceId)).currentSeq;
  const syncRes = await pushSyncOp(instance, ownerToken, `doc:${srcDoc.id}`, {
    op: "outline.batch",
    entityId: srcDoc.id,
    operations: [{ op: "update", nodeId: srcNode.id, contentMarkdown: "after" }],
  });
  const auditAfter = await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 500 });
  const newNonTransportAuditRows = auditAfter.filter(
    (l) => !auditBeforeIds.has(l.id) && l.action !== "POST /api/v1/sync/push",
  );
  const changes = await instance.kernel.syncAudit.listChangelogSince(owner.workspaceId, seqBefore, { limit: 50 });
  const syncMirrorOk =
    syncRes?.status === "applied" &&
    newNonTransportAuditRows.length === 0 &&
    changes.some((c) => c.entityType === CORE_ENTITY_TYPES.byKey.Document && c.entityId === srcDoc.id) &&
    changes.some((c) => c.entityType === CORE_ENTITY_TYPES.byKey.Document && c.entityId === sibDoc.id);

  return artDiffOk && outlineDiffOk && auditOk && syncMirrorOk;
}

function verifyDisplayAndAuditParityR8(events: readonly InkadeEvent[]): boolean {
  const token = `tok_${randomUUID().replace(/-/g, "")}`;
  const raw = `TIMEOUT Bearer ${token} SQLITE_BUSY /Users/secret/x.sqlite`;
  const wakeId = asWakeEventId(`wke_r8_${randomUUID().slice(0, 8)}`);
  const wakeCreatedAt = new Date().toISOString();
  const wake: WakeEnvelope = {
    id: wakeId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    bindingId: `bnd_r8_${randomUUID().slice(0, 8)}` as ThreadBindingId,
    target: { entityType: "document", entityId: "doc_r8" },
    targetTitle: "Doc",
    commentId: null,
    rootWakeId: null,
    hop: 0,
    senderPrincipalId: null,
    targetTrashedAt: null,
    targetAdeKind: "cursor",
    targetExternalThreadId: "ext_r8",
    targetWorkspacePath: "/workspace",
    targetTokenId: null,
    senderKind: "owner",
    senderName: "Owner",
    reason: "steering",
    summary: "r8",
    formattedPromptText: "r8",
    sourcePayload: {
      kind: "inkade.wake.v2",
      wakeId,
      reason: "steering",
      senderKind: "owner",
      senderName: "Owner",
      senderPrincipalId: null,
      target: { entityType: "document", entityId: "doc_r8" },
      targetTitle: "Doc",
      nodeId: null,
      commentId: null,
      bindingId: null,
      rootWakeId: null,
      hop: 0,
      summary: "r8",
      createdAt: wakeCreatedAt,
    },
    deliveryStatus: "failed",
    attemptCount: 1,
    lastError: raw,
    createdAt: wakeCreatedAt,
    deliveredAt: null,
    ackedAt: null,
  };
  const log: AuditLogRecord = {
    id: asAuditLogId(`aud_r8_${randomUUID().slice(0, 8)}`),
    workspaceId: DEFAULT_WORKSPACE_ID,
    principalKind: "token",
    tokenId: null,
    tokenName: "r8",
    transport: "mcp",
    action: "document.update",
    resource: "document:doc_r8",
    spaceId: DEFAULT_SPACE_IDS.research,
    documentId: null,
    entityType: "document",
    entityId: "doc_r8",
    decision: "denied",
    reason: `scope_denied ${raw}`,
    summary: "denied",
    createdAt: new Date().toISOString(),
  };
  const wakeOut = projectWakeEventForMcp(wake);
  const logOut = projectAuditLogForMcp(log);
  const wakeErr = typeof wakeOut.lastError === "string" ? wakeOut.lastError : "";
  const logReason = typeof logOut.reason === "string" ? logOut.reason : "";
  const hasCompleteEventTuple =
    events.length > 0 &&
    events.every(
      (ev) =>
        ev.type === "entity.changed" &&
        ev.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode &&
        typeof ev.entityId === "string" &&
        typeof ev.documentId === "string" &&
        ev.documentKind === DOCUMENT_KINDS.byKey.Outline &&
        typeof ev.spaceId === "string" &&
        typeof ev.trustTier === "string",
    );
  return (
    hasCompleteEventTuple &&
    wakeErr.includes("TIMEOUT") &&
    !wakeErr.includes(token) &&
    !wakeErr.includes("SQLITE_BUSY") &&
    !wakeErr.includes("/Users/secret") &&
    logReason.includes("scope_denied") &&
    !logReason.includes(token) &&
    !logReason.includes("SQLITE_BUSY")
  );
}

/**
 * Verifies R8 entity projection, outline three-entry parity (kind/cycle/trustTier/VERSION_CONFLICT),
 * revision diff & audit/sync_changelog parity, and redacted MCP diagnostics.
 */
export async function runEntityProjectionR8Probe(dir: string) {
  return observe(() =>
    withIsolatedApp(dir, async (instance) => {
      const owner = makeOwner();
      const ownerTok = await instance.services.token.createToken(owner, {
        name: `r8-owner-${randomUUID().slice(0, 8)}`,
        scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
      });
      if (typeof ownerTok.rawToken !== "string") {
        return { control: false, checks: {} };
      }
      const docsHandlers = createDocsPacksHandlers({
        services: instance.services,
        kernel: instance.kernel,
        activeToolsets: [],
      });
      const outlineHandlers = createOutlineTaskHandlers({
        services: instance.services,
        kernel: instance.kernel,
        activeToolsets: [],
      });

      const outlineKindRejectedAllThreeEntries = await verifyOutlineKindRejectedAllThreeEntries(
        instance,
        owner,
        ownerTok.rawToken,
        outlineHandlers,
      );
      const outlineCycleHandledConsistently = await verifyOutlineCycleHandledConsistently(
        instance,
        owner,
        ownerTok.rawToken,
        outlineHandlers,
      );
      const trustRes = await verifyOutlineTrustTierSseAndRestoreParity(instance, owner);
      const metadataVersionConflictUniform = await verifyMetadataVersionConflictUniform(
        instance,
        owner,
        ownerTok.rawToken,
      );
      const revisionDiffAndAuditParity = await verifyRevisionDiffAndAuditParity(
        instance,
        owner,
        ownerTok.rawToken,
        docsHandlers,
      );
      const displayAndAuditParityR8 = verifyDisplayAndAuditParityR8(trustRes.events);

      return {
        control: true,
        checks: {
          outlineKindRejectedAllThreeEntries,
          outlineCycleHandledConsistently,
          outlineTrustTierSseAndRestoreParity: trustRes.ok,
          metadataVersionConflictUniform,
          revisionDiffAndAuditParity,
          displayAndAuditParityR8,
        },
      };
    }),
  );
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  const dir = mkdtempSync(join(tmpdir(), "inkade-entity-projection-r8-probe-"));
  let exitCode = 0;
  try {
    const out = await runEntityProjectionR8Probe(dir);
    console.log(JSON.stringify(out, null, 2));
    if (
      !isRecord(out) ||
      out.control !== true ||
      !isRecord(out.checks) ||
      !Object.values(out.checks).every((value) => value === true)
    ) {
      exitCode = 1;
    }
  } catch (err) {
    exitCode = 1;
    console.error("Entity projection R8 probe failed:", err instanceof Error ? err.name : "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearTimeout(timer);
    process.exit(exitCode);
  }
}
