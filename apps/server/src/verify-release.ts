import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createClientDeterministicId,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  isInkadeError,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentId,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "./app.ts";
import { SyncBlobStore } from "./services/sync/sync-blob-store.ts";

async function pushDocument(
  client: InkadeClient,
  body: string | { readonly contentMarkdown: string },
  id: string,
  documentId = createClientDeterministicId(ID_PREFIXES.document),
  spaceId = DEFAULT_SPACE_IDS.research,
) {
  const clientId = `cli_release_${id}`;
  const request: SyncPushRequest = {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    clientId,
    mutations: [{
      mutationId: `mut_release_${id}`,
      clientId,
      clientSeq: 1,
      partitionKey: `doc:${documentId}`,
      createdAt: new Date().toISOString(),
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: documentId,
        payload: {
          spaceId,
          kind: "article",
          title: `Release fixture ${id}`,
          ...(typeof body === "string" ? { contentBlobSha256: body } : body),
          tags: [],
          pinned: false,
        },
      },
    }],
  };
  const response = await client.sync.push(request);
  const result = response.results[0];
  if (response.results.length !== 1 || result?.mutationId !== `mut_release_${id}`) {
    throw new Error("Unexpected sync result");
  }
  return { documentId, result, request };
}

async function verifyContentLimit(owner: InkadeClient) {
  const limit = DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH;
  if (limit !== 2_097_152) throw new Error("Unexpected document contract");
  const boundary = "a".repeat(limit);
  const overflow = boundary + "!";
  const stage = async (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const digest = sha256Hex(bytes);
    const total = Math.ceil(bytes.length / SYNC_BLOB_CHUNK_MAX_BYTES);
    for (let index = 0; index < total; index++) {
      const start = index * SYNC_BLOB_CHUNK_MAX_BYTES;
      const part = bytes.subarray(start, start + SYNC_BLOB_CHUNK_MAX_BYTES);
      const result = await owner.sync.uploadBlobChunk(digest, index, total, part);
      if (result.complete !== (index === total - 1) || result.byteSize !== start + part.length) {
        throw new Error("Unexpected staged byte count");
      }
    }
    return digest;
  };
  const roundTrip = async (text: string, via: "inline" | "staged", id: string) => {
    const body = via === "inline" ? { contentMarkdown: text } : await stage(text);
    const written = await pushDocument(owner, body, id);
    return written.result.status === "applied" &&
      (await owner.documents.get(written.documentId)).contentMarkdown === text;
  };
  const isAbsent = async (id: DocumentId) => {
    try {
      await owner.documents.get(id);
      return false;
    } catch (err) {
      if (isInkadeApiError(err) && err.status === 404 && err.code === "NOT_FOUND") return true;
      throw err;
    }
  };
  const inlineId = createClientDeterministicId(ID_PREFIXES.document);
  const blobId = createClientDeterministicId(ID_PREFIXES.document);
  const inlineAtLimit = await roundTrip(boundary, "inline", "limit_inline");
  const stagedAtLimit = await roundTrip(boundary, "staged", "limit_staged");
  const multibyteReadBack = await roundTrip("界".repeat(limit), "staged", "limit_multibyte");
  const inlineRejected = await pushDocument(owner, { contentMarkdown: overflow }, "over_inline", inlineId).then(
    () => false,
    (err: unknown) => {
      if (isInkadeApiError(err) && err.status === 400 && err.code === "VALIDATION_ERROR") return true;
      throw err;
    },
  );
  const staged = await pushDocument(owner, await stage(overflow), "over_staged", blobId);
  return {
    control: true,
    checks: {
      inlineAtLimit, stagedAtLimit, multibyteReadBack,
      inlineRejected, inlineAbsent: await isAbsent(inlineId),
      stagedRejected: staged.result.status === "rejected" && staged.result.errorCode === "VALIDATION_ERROR",
      stagedAbsent: await isAbsent(blobId),
    },
  };
}

async function stagingWriter(owner: InkadeClient, baseUrl: string) {
  const { rawToken } = await owner.tokens.create({
    name: "Release staging probe",
    scope: { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: true },
  });
  if (!rawToken) throw new Error("Missing fixture principal");
  const other = createInkadeClient({ baseUrl, token: rawToken });
  const controlContent = randomUUID();
  const controlDigest = sha256Hex(controlContent);
  const controlBytes = new TextEncoder().encode(controlContent);
  const upload = await other.sync.uploadBlobChunk(controlDigest, 0, 1, controlBytes);
  const controlWrite = await pushDocument(other, controlDigest, "control");
  if (!upload.complete || controlWrite.result.status !== "applied" ||
      (await other.documents.get(controlWrite.documentId)).contentMarkdown !== controlContent) {
    throw new Error("Token write control failed");
  }
  return other;
}

async function verifyStaging(owner: InkadeClient, baseUrl: string) {
  const other = await stagingWriter(owner, baseUrl);
  const content = `Isolated staging fixture ${randomUUID()}`;
  const digest = sha256Hex(content);
  const bytes = new TextEncoder().encode(content);
  const stage = await owner.sync.uploadBlobChunk(digest, 0, 1, bytes);
  if (!stage.complete || stage.byteSize !== bytes.length) throw new Error("Staging control failed");

  // Both writers must be able to commit their own content, even for the same digest.
  const foreign = await pushDocument(other, digest, "foreign");
  const ownerWrite = await pushDocument(owner, digest, "owner");
  const ownerReadBack = ownerWrite.result.status === "applied" &&
    (await owner.documents.get(ownerWrite.documentId)).contentMarkdown === content;
  const second = await owner.sync.uploadBlobChunk(digest, 0, 1, bytes);
  if (!second.complete) throw new Error("Restaging control failed");
  const otherCannotConsume = foreign.result.status === "rejected" && foreign.result.errorCode === "BLOB_NOT_FOUND";
  const part = await other.sync.uploadBlobChunk(digest, 0, 2, bytes.subarray(0, 5)).catch((error: unknown) => {
    if (!isInkadeApiError(error) || error.status !== 400 || error.code !== "VALIDATION_ERROR") throw error;
    // The same identity just uploaded successfully. Another owner's chunk layout must be invisible.
    return null;
  });
  if (!part) {
    return { control: true, checks: { otherCannotConsume, ownerReadBack, metadataIsolated: false } };
  }
  const last = await other.sync.uploadBlobChunk(digest, 1, 2, bytes.subarray(5));
  const ownWrite = await pushDocument(other, digest, "token");
  const finalOwner = await pushDocument(owner, digest, "retained");
  return {
    control: true,
    checks: {
      metadataIsolated: !part.complete && part.receivedChunks === 1 && part.byteSize === 5,
      otherCannotConsume,
      ownerReadBack,
      sameBytesIndependent: last.complete && ownWrite.result.status === "applied" &&
        (await other.documents.get(ownWrite.documentId)).contentMarkdown === content &&
        finalOwner.result.status === "applied" &&
        (await owner.documents.get(finalOwner.documentId)).contentMarkdown === content,
    },
  };
}

type ProbeStore = ReturnType<typeof createInkadeApp>["services"]["syncBlobStore"];

async function verifyConcurrentUploads(left: InkadeClient, right: InkadeClient) {
  const text = `Concurrent staging ${randomUUID()}`;
  const digest = sha256Hex(text);
  const bytes = new TextEncoder().encode(text);
  const cuts = [3, 11] as const;
  const writers = [left, right] as const;
  const starts = await Promise.allSettled(writers.map((client, index) =>
    client.sync.uploadBlobChunk(digest, 0, 2, bytes.slice(0, cuts[index]))));
  for (const start of starts) {
    if (start.status === "rejected") {
      if (isInkadeApiError(start.reason) && start.reason.code === "FORBIDDEN") return false;
      throw start.reason;
    }
  }
  if (!starts.every((part, index) => part.status === "fulfilled" && !part.value.complete &&
    part.value.receivedChunks === 1 && part.value.byteSize === cuts[index])) return false;
  const ends = await Promise.all(writers.map((client, index) =>
    client.sync.uploadBlobChunk(digest, 1, 2, bytes.slice(cuts[index]))));
  if (!ends.every((part) => part.complete && part.byteSize === bytes.byteLength)) return false;
  const reads = await Promise.all(writers.map(async (client, index) => {
    const write = await pushDocument(client, digest, `parallel_${index}`);
    return write.result.status === "applied" && !write.result.idempotentReplay &&
      (await client.documents.get(write.documentId)).contentMarkdown === text;
  }));
  return reads.every(Boolean);
}

async function verifyReadAuthorization(writer: InkadeClient, store: ProbeStore) {
  const text = `Scoped staging ${randomUUID()}`;
  const digest = sha256Hex(text);
  const upload = await writer.sync.uploadBlobChunk(digest, 0, 1, new TextEncoder().encode(text));
  if (!upload.complete) throw new Error("Missing scoped staging control");
  const read = store.readAssembledUtf8.bind(store);
  let reads = 0;
  store.readAssembledUtf8 = (...args) => {
    reads += 1;
    return read(...args);
  };
  try {
    const denied = await pushDocument(writer, digest, "hidden_space", createClientDeterministicId(ID_PREFIXES.document), DEFAULT_SPACE_IDS.inbox);
    const deniedReads = reads;
    const control = await pushDocument(writer, digest, "visible_space");
    if (reads - deniedReads !== 1 || control.result.status !== "applied" ||
        (await writer.documents.get(control.documentId)).contentMarkdown !== text) {
      throw new Error("Missing scoped read instrumentation control");
    }
    return denied.result.status === "rejected" && denied.result.errorCode === "NOT_FOUND" && deniedReads === 0;
  } finally {
    store.readAssembledUtf8 = read;
  }
}

async function verifyRetryDuringRelease(owner: InkadeClient, store: ProbeStore) {
  const text = `Staging incarnation ${randomUUID()}`;
  const digest = sha256Hex(text);
  const bytes = new TextEncoder().encode(text);
  const stage = () => owner.sync.uploadBlobChunk(digest, 0, 1, bytes);
  if (!(await stage()).complete) throw new Error("Missing generation control");
  // Interpose only at the actual post-commit boundary. Both the retry and the
  // subsequent push use the public API; the original cleanup still runs.
  const release = store.releaseAssembledBlob.bind(store);
  const outcomes: boolean[] = [];
  let retried = false;
  store.releaseAssembledBlob = async (...args) => {
    retried = (await stage()).complete;
    const removed = await release(...args);
    outcomes.push(removed);
    return removed;
  };
  try {
    const first = await pushDocument(owner, digest, "before_retry");
    if (first.result.status !== "applied" || !retried || outcomes.length !== 1 ||
        (await owner.documents.get(first.documentId)).contentMarkdown !== text) {
      throw new Error("Missing release interleaving control");
    }
  } finally {
    store.releaseAssembledBlob = release;
  }
  const next = await pushDocument(owner, digest, "after_retry");
  const consumed = await pushDocument(owner, digest, "after_second_commit");
  return outcomes[0] === false && next.result.status === "applied" && !next.result.idempotentReplay &&
    (await owner.documents.get(next.documentId)).contentMarkdown === text &&
    consumed.result.status === "rejected" && consumed.result.errorCode === "BLOB_NOT_FOUND";
}

async function expectRateLimited(action: Promise<unknown>): Promise<boolean> {
  return action.then(
    () => false,
    (error: unknown) => {
      if (isInkadeError(error) && error.code === "RATE_LIMITED") return true;
      throw error;
    },
  );
}

async function verifyQuotaIsolation(dir: string): Promise<boolean> {
  const quotaDir = join(dir, "isolated-quota-app");
  mkdirSync(quotaDir, { recursive: false, mode: 0o700 });
  const limits = { maxBlobsPerPrincipal: 1, maxBytesPerPrincipal: 32 };
  const store = new SyncBlobStore(quotaDir, limits);
  const ws = "ws_release_quota";
  const actorA = "user:usr_quota_a";
  const actorB = "token:tok_quota_b";
  const encode = (text: string) => new TextEncoder().encode(text);
  const keyFor = (actorKey: string, text: string) => ({
    workspaceId: ws,
    actorKey,
    sha256: sha256Hex(text),
  });
  const textA1 = `qa1-${randomUUID().slice(0, 8)}`;
  const textA2 = `qa2-${randomUUID().slice(0, 8)}`;
  const textA3 = `qa3-${randomUUID().slice(0, 8)}`;
  const textB1 = `qb1-${randomUUID().slice(0, 8)}`;
  const textB2 = `qb2-${randomUUID().slice(0, 8)}`;
  const keyA1 = keyFor(actorA, textA1);
  const keyA2 = keyFor(actorA, textA2);
  const keyA3 = keyFor(actorA, textA3);
  const keyB1 = keyFor(actorB, textB1);
  const keyB2 = keyFor(actorB, textB2);

  if (!(await store.putChunk(keyA1, 0, 1, encode(textA1))).complete) {
    throw new Error("Missing quota baseline control for actor A");
  }
  const aBlocked = await expectRateLimited(store.putChunk(keyA2, 0, 1, encode(textA2)));
  const bAllowed = (await store.putChunk(keyB1, 0, 1, encode(textB1))).complete;
  if (!aBlocked || !bAllowed) return false;

  const readA1 = await store.readAssembledUtf8(keyA1);
  const readB1 = await store.readAssembledUtf8(keyB1);
  if (!readA1 || readA1.markdown !== textA1 || !readB1 || readB1.markdown !== textB1) {
    throw new Error("Missing quota readback control");
  }
  // Cross-actor release must return false and preserve both owners' quota and bytes.
  if (await store.releaseAssembledBlob({ key: keyB1, generation: readA1.receipt.generation })) {
    return false;
  }
  if (await store.releaseAssembledBlob({ key: keyA1, generation: readB1.receipt.generation })) {
    return false;
  }
  if (!(await store.releaseAssembledBlob(readA1.receipt))) return false;
  if (!(await store.putChunk(keyA2, 0, 1, encode(textA2))).complete) return false;
  if ((await store.readAssembledUtf8(keyB1))?.markdown !== textB1) return false;
  if (!(await expectRateLimited(store.putChunk(keyB2, 0, 1, encode(textB2))))) return false;

  // Reopen against disk to verify recovered per-actor quota without cross-actor contamination.
  const reopened = new SyncBlobStore(quotaDir, limits);
  const aStillLimited = await expectRateLimited(reopened.putChunk(keyA3, 0, 1, encode(textA3)));
  const bReadAfterReopen = await reopened.readAssembledUtf8(keyB1);
  if (!aStillLimited || !bReadAfterReopen || bReadAfterReopen.markdown !== textB1) return false;
  if (!(await reopened.releaseAssembledBlob(bReadAfterReopen.receipt))) return false;
  const bRecovered = await reopened.putChunk(keyB2, 0, 1, encode(textB2));
  return bRecovered.complete && (await reopened.readAssembledUtf8(keyB2))?.markdown === textB2;
}

async function verifyExpiryIsolation(dir: string): Promise<boolean> {
  const expiryDir = join(dir, "isolated-expiry-app");
  mkdirSync(expiryDir, { recursive: false, mode: 0o700 });
  const store = new SyncBlobStore(expiryDir, { maxBlobsPerPrincipal: 1 });
  const ws = "ws_release_expiry";
  const actorA = "user:usr_expiry_a";
  const actorB = "token:tok_expiry_b";
  const encode = (text: string) => new TextEncoder().encode(text);
  const keyFor = (actorKey: string, text: string) => ({
    workspaceId: ws,
    actorKey,
    sha256: sha256Hex(text),
  });
  const textA1 = `ea1-${randomUUID().slice(0, 8)}`;
  const textA2 = `ea2-${randomUUID().slice(0, 8)}`;
  const textB1 = `eb1-${randomUUID().slice(0, 8)}`;
  const textB2 = `eb2-${randomUUID().slice(0, 8)}`;
  const keyA1 = keyFor(actorA, textA1);
  const keyA2 = keyFor(actorA, textA2);
  const keyB1 = keyFor(actorB, textB1);
  const keyB2 = keyFor(actorB, textB2);

  if (
    !(await store.putChunk(keyA1, 0, 1, encode(textA1))).complete ||
    !(await store.putChunk(keyB1, 0, 1, encode(textB1))).complete
  ) {
    throw new Error("Missing expiry baseline control");
  }
  const readA1 = await store.readAssembledUtf8(keyA1);
  if (!readA1 || readA1.markdown !== textA1) throw new Error("Missing expiry read control");

  const expiredDir = join(expiryDir, "sync-staging", ws, sha256Hex(actorA), keyA1.sha256);
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const entry of readdirSync(expiredDir)) {
    utimesSync(join(expiredDir, entry), past, past);
  }
  utimesSync(expiredDir, past, past);

  const pruned = await store.pruneExpiredBlobs(60_000);
  if (pruned !== 1) return false;
  if ((await store.readAssembledUtf8(keyA1)) !== null) return false;
  if ((await store.readAssembledUtf8(keyB1))?.markdown !== textB1) return false;
  if (!(await expectRateLimited(store.putChunk(keyB2, 0, 1, encode(textB2))))) return false;
  if (!(await store.putChunk(keyA2, 0, 1, encode(textA2))).complete) return false;
  if (await store.releaseAssembledBlob(readA1.receipt)) return false;
  return (await store.readAssembledUtf8(keyA2))?.markdown === textA2;
}

async function verifyStagingLifecycle(owner: InkadeClient, baseUrl: string, store: ProbeStore, dir: string) {
  const other = await stagingWriter(owner, baseUrl);
  const content = `Release cycle ${randomUUID()}`;
  const digest = sha256Hex(content);
  const bytes = new TextEncoder().encode(content);
  const stage = async () => {
    const upload = await owner.sync.uploadBlobChunk(digest, 0, 1, bytes);
    if (!upload.complete || upload.byteSize !== bytes.length) throw new Error("Incomplete staging");
  };
  const readBack = async (id: string) => {
    const write = await pushDocument(owner, digest, id);
    return write.result.status === "applied" && !write.result.idempotentReplay &&
      (await owner.documents.get(write.documentId)).contentMarkdown === content;
  };
  await stage();
  const first = await pushDocument(owner, digest, "cycle");
  if (first.result.status !== "applied" || first.result.idempotentReplay ||
      (await owner.documents.get(first.documentId)).contentMarkdown !== content) {
    throw new Error("Missing committed upload control");
  }
  const afterCommit = await pushDocument(owner, digest, "consumed");
  await stage();
  const replay = await owner.sync.push(first.request);
  if (replay.results.length !== 1 || replay.results[0]?.mutationId !== first.result.mutationId ||
      !replay.results[0].idempotentReplay) throw new Error("Missing replay control");
  const replayPreservesUpload = await readBack("after_replay");
  await stage();
  const ignored = await pushDocument(owner, digest, "ignored", first.documentId);
  if (ignored.result.status !== "applied" || ignored.result.idempotentReplay) throw new Error("Missing existing ID control");
  const ignoredUpsertPreservesUpload = await readBack("after_ignored");

  // A bad upload should be rejected identically whether another identity staged this digest or not.
  const rejectsMismatch = async (hash: string) => {
    try {
      await other.sync.uploadBlobChunk(hash, 0, 1, bytes.subarray(0, 1));
      return false;
    } catch (error) {
      if (isInkadeApiError(error) && error.status === 400 && error.code === "VALIDATION_ERROR") return true;
      throw error;
    }
  };
  if (!await rejectsMismatch(sha256Hex(randomUUID()))) throw new Error("Missing mismatch control");
  await stage();
  const completeIsolated = await rejectsMismatch(digest);
  return {
    control: true,
    surface: "http + sync-blob-store-control",
    checks: {
      releasedAfterCommit: afterCommit.result.status === "rejected" && afterCommit.result.errorCode === "BLOB_NOT_FOUND",
      replayPreservesUpload, ignoredUpsertPreservesUpload, completeIsolated,
      ownerRetained: await readBack("after_mismatch"),
      quotaIsolated: await verifyQuotaIsolation(dir),
      concurrentUploadsIsolated: await verifyConcurrentUploads(other, await stagingWriter(owner, baseUrl)),
      expiryIsolated: await verifyExpiryIsolation(dir),
      authorizedBeforeRead: await verifyReadAuthorization(other, store),
      releaseGenerationBound: await verifyRetryDuringRelease(owner, store),
    },
  };
}

async function verifyStaleDelete(owner: InkadeClient, retrash: boolean) {
  const bytes = Buffer.from(randomUUID());
  const { attachment } = await owner.attachments.upload({
    filename: "trash.txt", mimeType: "text/plain", data: bytes,
  });
  const contentMarkdown = `[evidence](/api/v1/attachments/${attachment.id}/download)`;
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: `Trash fixture ${retrash}`, contentMarkdown,
  });
  const target = { entityType: "document", entityId: doc.id } as const;
  const attachmentIntact = async () =>
    (await owner.attachments.list(target)).some((row) => row.id === attachment.id) &&
    bytes.equals(await owner.attachments.download(attachment.id));
  if (!(await attachmentIntact())) throw new Error("Attachment control failed");
  const first = await owner.documents.trash(doc.id);
  const restored = await owner.documents.restore(doc.id);
  if (!first.trashedAt || restored.trashedAt !== null || restored.contentMarkdown !== contentMarkdown) {
    throw new Error("Restore control failed");
  }
  const latest = retrash ? await owner.documents.trash(doc.id) : restored;
  const expectedTrashGeneration = first.trashGeneration;
  const lost = { survives: false, attachment: false };
  if (!expectedTrashGeneration || restored.trashGeneration ||
      (retrash && (!latest.trashGeneration || latest.trashGeneration === expectedTrashGeneration))) return lost;
  const rejected = await owner.documents.delete(doc.id, { hard: true, expectedTrashGeneration }).then(
    () => false,
    (error: unknown) => {
      if (!isInkadeApiError(error)) throw error;
      return error.status === 409 && error.code === "CONFLICT";
    },
  );
  if (!rejected) return lost;
  try {
    if (retrash) {
      const row = (await owner.documents.list({ trashedOnly: true })).find((item) => item.id === doc.id);
      if (!row?.trashedAt || row.trashGeneration !== latest.trashGeneration) return lost;
      await owner.documents.restore(doc.id);
    }
    const stored = await owner.documents.get(doc.id);
    return {
      survives: stored.trashedAt === null && stored.contentMarkdown === contentMarkdown,
      attachment: await attachmentIntact(),
    };
  } catch (error) {
    if (isInkadeApiError(error) && error.status === 404) return lost;
    throw error;
  }
}

async function verifyTrash(owner: InkadeClient) {
  const restored = await verifyStaleDelete(owner, false);
  const retrash = await verifyStaleDelete(owner, true);
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Valid purge control", contentMarkdown: randomUUID(),
  });
  const { trashGeneration } = await owner.documents.trash(doc.id);
  const listed = (await owner.documents.list({ trashedOnly: true })).find((item) => item.id === doc.id);
  let confirmedPurge = false;
  if (trashGeneration && listed?.trashGeneration === trashGeneration) {
    const deleted = await owner.documents.delete(doc.id, { hard: true, expectedTrashGeneration: trashGeneration });
    confirmedPurge = "deleted" in deleted && deleted.deleted && deleted.id === doc.id &&
      !(await owner.documents.list({ includeTrashed: true })).some((item) => item.id === doc.id) &&
      await owner.documents.restore(doc.id).then(() => false, (err: unknown) => isInkadeApiError(err) && err.status === 404);
  }
  return { control: true, checks: {
    restoredSurvives: restored.survives,
    newTrashGenerationSurvives: retrash.survives,
    attachmentsIntact: restored.attachment && retrash.attachment,
    confirmedPurge,
  } };
}

async function verifyAttachment(owner: InkadeClient, baseUrl: string) {
  const upload = (contentBase64: string) => fetch(`${baseUrl}/api/v1/attachments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: "release.bin", mimeType: "application/octet-stream", contentBase64 }),
    signal: AbortSignal.timeout(5_000),
  });
  const bytes = Buffer.from([0, 1, 255, 253]);
  const valid = await upload(bytes.toString("base64"));
  await valid.arrayBuffer();
  const before = await owner.attachments.list();
  const item = before.find((record) => record.filename === "release.bin");
  if (valid.status !== 201 || !item || !bytes.equals(await owner.attachments.download(item.id))) {
    throw new Error("Upload control failed");
  }
  const invalid = await upload("!!!not-base64!!!");
  await invalid.arrayBuffer();
  const after = await owner.attachments.list();
  return {
    control: true,
    checks: {
      attachmentRejected: invalid.status === 400,
      attachmentUnchanged: before.length === after.length && after.some((row) => row.id === item.id),
    },
  };
}

async function observe(probe: () => Promise<unknown>) {
  try {
    return await probe();
  } catch (error) {
    // Never write raw HTTP bodies, tokens or user content to the release report.
    const kind = error instanceof Error ? error.name : "probe-error";
    const code = isInkadeApiError(error) ? error.code : kind;
    console.error("[release] Probe did not finish:", code);
    return { control: false, error: code };
  }
}

async function run(dir: string) {
  // A caller-supplied directory must never reopen an existing database or staging area.
  const dataDir = join(dir, "isolated-app");
  mkdirSync(dataDir, { recursive: false, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"), dataDir, localAutoAuth: true,
    seedMode: "structure_only", authSecret: randomUUID(), basePath: "",
  });
  try {
    await instance.ready;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, http) => instance.fetch(req, http) });
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const owner = createInkadeClient({ baseUrl });
      const results = {
        "server-sync-v3-2": await observe(() => verifyContentLimit(owner)),
        "server-sync-v3-3": await observe(() => verifyStaging(owner, baseUrl)),
        R5: await observe(() => verifyStagingLifecycle(owner, baseUrl, instance.services.syncBlobStore, dir)),
        "web-capture-docs-1": await observe(() => verifyTrash(owner)),
        "server-api-scope-3": await observe(() => verifyAttachment(owner, baseUrl)),
      };
      writeFileSync(join(dir, "observations.json"), JSON.stringify(results), { flag: "wx" });
    } finally {
      await server.stop(true);
    }
  } finally {
    await instance.shutdown();
  }
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 20_000);
  let code = 0;
  try {
    const dir = process.argv[2];
    if (!dir) throw new Error("Use bun run release:gate to allocate isolated storage");
    await run(dir);
  } catch (error) {
    code = 2;
    console.error("Release probe setup failed:", error instanceof Error ? error.name : "unknown");
  } finally {
    clearTimeout(timer);
    process.exit(code);
  }
}
