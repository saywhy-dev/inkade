import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  type SyncPushRequest,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import { createInkadeApp } from "./app.ts";

async function pushDocument(
  client: InkadeClient,
  sha256: string,
  id: string,
  documentId = createClientDeterministicId(ID_PREFIXES.document),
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
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `Release fixture ${id}`,
          contentBlobSha256: sha256,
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

async function verifyStagingLifecycle(owner: InkadeClient, baseUrl: string) {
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
    checks: {
      releasedAfterCommit: afterCommit.result.status === "rejected" && afterCommit.result.errorCode === "BLOB_NOT_FOUND",
      replayPreservesUpload, ignoredUpsertPreservesUpload, completeIsolated,
      ownerRetained: await readBack("after_mismatch"),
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
        "server-sync-v3-3": await observe(() => verifyStaging(owner, baseUrl)),
        R5: await observe(() => verifyStagingLifecycle(owner, baseUrl)),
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
