import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { asUserId, trashGenerationSchema, type DocumentId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID, type InkadeDbKernel } from "@inkade/db";
import { isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";

export interface TrashR4ProbeContext {
  readonly owner: InkadeClient;
  readonly baseUrl: string;
  readonly kernel: InkadeDbKernel;
  readonly services: InkadeServices;
  readonly dataDir: string;
}

function makeOwnerPrincipal(): Principal {
  const userId = asUserId("usr_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    actorType: "human",
    actorId: userId,
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
  };
}

function isApiConflict(error: unknown): boolean {
  return isInkadeApiError(error) && (error.status === 409 || error.code === "VERSION_CONFLICT");
}

export async function verifyDocOverwrite(owner: InkadeClient) {
  const initialBody = `base-${randomUUID()}`;
  const remoteBody = `remote-${randomUUID()}`;
  const overwriteBody = `overwrite-${randomUUID()}`;

  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "ADV-04 overwrite probe",
    contentMarkdown: initialBody,
  });
  const remote = await owner.documents.update(doc.id, {
    contentMarkdown: remoteBody,
    expectedVersion: doc.version,
  });
  if (remote.version !== doc.version + 1 || remote.contentMarkdown !== remoteBody) {
    throw new Error("Overwrite probe setup failed");
  }

  const conflictDetected = await owner.documents
    .update(doc.id, { contentMarkdown: overwriteBody, expectedVersion: doc.version })
    .then(
      () => false,
      (error: unknown) => {
        if (!isInkadeApiError(error)) throw error;
        return error.status === 409 && error.code === "VERSION_CONFLICT";
      },
    );

  const latest = await owner.documents.get(doc.id);
  const overwritten = await owner.documents.update(doc.id, {
    contentMarkdown: overwriteBody,
    expectedVersion: latest.version,
  });
  const overwriteAccepted =
    overwritten.version === latest.version + 1 && overwritten.contentMarkdown === overwriteBody;

  const readBack = await owner.documents.get(doc.id);
  const readBackMatches =
    readBack.version === overwritten.version && readBack.contentMarkdown === overwriteBody;

  const staleAfterOverwriteRejected = await owner.documents
    .update(doc.id, { contentMarkdown: `stale-${randomUUID()}`, expectedVersion: latest.version })
    .then(
      () => false,
      (error: unknown) => isApiConflict(error),
    );

  return {
    control: true,
    checks: {
      conflictDetected,
      overwriteAccepted,
      readBackMatches,
      staleAfterOverwriteRejected,
    },
  };
}

async function verifySinglePurgeAndAuth(owner: InkadeClient, baseUrl: string): Promise<boolean> {
  const bytes = Buffer.from(randomUUID());
  const { attachment } = await owner.attachments.upload({
    filename: "r4-single.txt",
    mimeType: "text/plain",
    data: bytes,
  });
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R4 single purge",
    contentMarkdown: `[att](/api/v1/attachments/${attachment.id}/download)`,
  });
  const trashed = await owner.documents.trash(doc.id);
  if (!trashed.trashGeneration) throw new Error("R4 single purge control missing trashGeneration");

  const { rawToken } = await owner.tokens.create({
    name: "R4 denyHardDelete",
    scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
  });
  if (!rawToken) throw new Error("R4 denyHardDelete token creation failed");
  const { createInkadeClient } = await import("@inkade/sdk");
  const deniedClient = createInkadeClient({ baseUrl, token: rawToken });

  const denyRejected = await deniedClient.documents
    .delete(doc.id, { hard: true, expectedTrashGeneration: trashed.trashGeneration })
    .then(
      () => false,
      (error: unknown) =>
        isInkadeApiError(error) && error.status === 403 && error.code === "HARD_DELETE_BLOCKED",
    );
  const wrongGenRejected = await owner.documents
    .delete(doc.id, { hard: true, expectedTrashGeneration: randomUUID() })
    .then(
      () => false,
      (error: unknown) => isInkadeApiError(error) && error.status === 409 && error.code === "CONFLICT",
    );
  const stillIntactBeforePurge = bytes.equals(await owner.attachments.download(attachment.id));
  const purged = await owner.documents.delete(doc.id, {
    hard: true,
    expectedTrashGeneration: trashed.trashGeneration,
  });
  const goneAfterPurge = await owner.documents.get(doc.id).then(
    () => false,
    (error: unknown) => isInkadeApiError(error) && error.status === 404,
  );
  return (
    denyRejected &&
    wrongGenRejected &&
    stillIntactBeforePurge &&
    "deleted" in purged &&
    purged.deleted &&
    goneAfterPurge
  );
}

async function verifyBulkPartialAndGeneration(owner: InkadeClient): Promise<boolean> {
  const docA = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R4 bulk A",
    contentMarkdown: randomUUID(),
  });
  const docB = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R4 bulk B",
    contentMarkdown: randomUUID(),
  });
  const trashA = await owner.documents.trash(docA.id);
  const trashB1 = await owner.documents.trash(docB.id);
  await owner.documents.restore(docB.id);
  const trashB2 = await owner.documents.trash(docB.id);
  if (!trashA.trashGeneration || !trashB1.trashGeneration || !trashB2.trashGeneration) {
    throw new Error("R4 bulk control missing trashGeneration");
  }
  const results = await Promise.allSettled([
    owner.documents.delete(docA.id, { hard: true, expectedTrashGeneration: trashA.trashGeneration }),
    owner.documents.delete(docB.id, { hard: true, expectedTrashGeneration: trashB1.trashGeneration }),
  ]);
  const aPurged = results[0]?.status === "fulfilled";
  const bRejected =
    results[1]?.status === "rejected" &&
    isInkadeApiError(results[1].reason) &&
    results[1].reason.status === 409 &&
    results[1].reason.code === "CONFLICT";
  const remaining = await owner.documents.list({ trashedOnly: true, limit: 200 });
  const aGone = !remaining.some((item) => item.id === docA.id);
  const bStillThere = remaining.some(
    (item) => item.id === docB.id && item.trashGeneration === trashB2.trashGeneration,
  );
  // Clean up remaining fixture row.
  await owner.documents.delete(docB.id, {
    hard: true,
    expectedTrashGeneration: trashB2.trashGeneration,
  });
  return aPurged && bRejected && aGone && bStillThere;
}

async function verifyUndoRestoreRoundTrip(owner: InkadeClient): Promise<boolean> {
  const bytes = Buffer.from(randomUUID());
  const { attachment } = await owner.attachments.upload({
    filename: "r4-undo.txt",
    mimeType: "text/plain",
    data: bytes,
  });
  const contentMarkdown = `[undo](/api/v1/attachments/${attachment.id}/download)`;
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R4 undo roundtrip",
    contentMarkdown,
  });
  const trashed = await owner.documents.trash(doc.id);
  const restored = await owner.documents.restore(doc.id);
  const fetched = await owner.documents.get(doc.id);
  const attOk = bytes.equals(await owner.attachments.download(attachment.id));
  const trashedList = await owner.documents.list({ trashedOnly: true, limit: 200 });
  return (
    Boolean(trashed.trashGeneration) &&
    restored.trashedAt === null &&
    restored.trashGeneration === null &&
    fetched.contentMarkdown === contentMarkdown &&
    attOk &&
    !trashedList.some((item) => item.id === doc.id)
  );
}

async function verifyTxRollbackNoLeak(ctx: TrashR4ProbeContext): Promise<boolean> {
  const ownerPrincipal = makeOwnerPrincipal();
  const bytes = new TextEncoder().encode(`rollback-${randomUUID()}`);
  const uploaded = await ctx.services.attachment.uploadAttachment(ownerPrincipal, {
    filename: "r4-rollback.txt",
    mimeType: "text/plain",
    bytes,
  });
  const doc = await ctx.services.document.createDocument(ownerPrincipal, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "R4 rollback",
    contentMarkdown: `[rb](/api/v1/attachments/${uploaded.attachment.id}/download)`,
  });
  const trashed = await ctx.services.document.trashDocument(ownerPrincipal, doc.id);
  if (!trashed.trashGeneration) throw new Error("R4 rollback control missing trashGeneration");

  const blobPath = join(ctx.dataDir, "attachments", uploaded.attachment.storageKey);
  const origCapture = ctx.services.audit.captureOrRecord.bind(ctx.services.audit);
  const origRemove = ctx.services.vectorIndex.removeDocument.bind(ctx.services.vectorIndex);
  let vectorIndexCalled = false;
  ctx.services.audit.captureOrRecord = () => Promise.reject(new Error("probe-audit-rollback"));
  ctx.services.vectorIndex.removeDocument = (wsId, docId) => {
    vectorIndexCalled = true;
    return origRemove(wsId, docId);
  };
  try {
    const failed = await ctx.services.document
      .hardDeleteDocument(ownerPrincipal, doc.id, trashed.trashGeneration)
      .then(
        () => false,
        () => true,
      );
    const docSurvived = (await ctx.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, doc.id)) !== null;
    const pending = await ctx.kernel.blob.listPendingBlobUnlinks(DEFAULT_WORKSPACE_ID);
    const noPendingUnlink = !pending.some((item) => item.storageKey === uploaded.attachment.storageKey);
    const blobExists = existsSync(blobPath);
    return failed && docSurvived && noPendingUnlink && blobExists && !vectorIndexCalled;
  } finally {
    ctx.services.audit.captureOrRecord = origCapture;
    ctx.services.vectorIndex.removeDocument = origRemove;
  }
}

async function verifyEmptyOver50Pages(ctx: TrashR4ProbeContext): Promise<boolean> {
  const ownerPrincipal = makeOwnerPrincipal();
  const deepSpace = await ctx.services.space.createSpace(ownerPrincipal, {
    name: "R4 Deep Trash",
    slug: `r4-deep-trash-${randomUUID().slice(0, 8)}`,
  });
  const TOTAL_ROWS = 2551;
  const PAGE_SIZE = 50;
  const seededIds = new Set<DocumentId>();

  await ctx.kernel.tx.runInTx(async () => {
    for (let i = 0; i < TOTAL_ROWS; i += 1) {
      const created = await ctx.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: deepSpace.id,
        kind: "article",
        title: `Deep ${i + 1}`,
        contentMarkdown: `d${i + 1}`,
      });
      await ctx.kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, created.id);
      seededIds.add(created.id);
    }
  });

  const seenIds = new Set<DocumentId>();
  let cursor: string | undefined;
  let pages = 0;
  while (true) {
    const page = await ctx.owner.documents.listPage({
      spaceId: deepSpace.id,
      trashedOnly: true,
      limit: PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });
    pages += 1;
    if (page.total !== TOTAL_ROWS) return false;
    for (const doc of page.documents) {
      if (seenIds.has(doc.id)) return false;
      if (!trashGenerationSchema.safeParse(doc.trashGeneration).success) return false;
      seenIds.add(doc.id);
    }
    if (!page.hasMore) break;
    if (!page.nextCursor || page.documents.length === 0 || pages > 60) return false;
    cursor = page.nextCursor;
  }
  return pages === 52 && seenIds.size === TOTAL_ROWS && [...seededIds].every((id) => seenIds.has(id));
}

export async function verifyTrashLifecycleR4(ctx: TrashR4ProbeContext) {
  const singlePurgeAndAuth = await verifySinglePurgeAndAuth(ctx.owner, ctx.baseUrl);
  const bulkPartialAndGeneration = await verifyBulkPartialAndGeneration(ctx.owner);
  const undoRestoreRoundTrip = await verifyUndoRestoreRoundTrip(ctx.owner);
  const txRollbackNoLeak = await verifyTxRollbackNoLeak(ctx);
  const emptyOver50Pages = await verifyEmptyOver50Pages(ctx);
  return {
    control: true,
    checks: {
      singlePurgeAndAuth,
      bulkPartialAndGeneration,
      emptyOver50Pages,
      undoRestoreRoundTrip,
      txRollbackNoLeak,
    },
  };
}
