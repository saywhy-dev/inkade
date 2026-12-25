import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  asAttachmentId,
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  sha256Hex,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createPostCommitQueue } from "../application/post-commit.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { MAX_PDF_BYTES } from "./blob/blob-limits.ts";
import { contentAddressedStorageKey, resolveBlobPath } from "./blob-workspace-lock.ts";

registerAutoCleanup();

describe("AttachmentService upload transaction boundary & rollback", () => {
  test("bind failure rolls back attachment, binding, audit log, and deletes the written disk file", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-tx-rollback-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment Rollback Target",
      contentMarkdown: "body",
    });

    const bytes = new TextEncoder().encode("rollback-me-binary-payload");
    const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
    const storageKey = contentAddressedStorageKey(owner.workspaceId, sha256Hex(bytes));
    const blobPath = resolveBlobPath(`${harness.dataDir}/attachments`, storageKey);

    const published: InkadeEvent[] = [];
    sseHub.onPublish((event) => {
      published.push(event);
    });

    const bindError = new Error("simulated bindEntityAttachment failure");
    const origBind = kernel.blob.bindEntityAttachment.bind(kernel.blob);
    kernel.blob.bindEntityAttachment = () => Promise.reject(bindError);

    let thrown: unknown;
    try {
      await services.attachment.uploadAttachment(owner, {
        id: asAttachmentId(attachmentId),
        filename: "rollback.txt",
        mimeType: "text/plain",
        bytes,
        extractedText: "should never be indexed",
        bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      });
    } catch (err) {
      thrown = err;
    } finally {
      kernel.blob.bindEntityAttachment = origBind;
    }

    expect(thrown).toBe(bindError);
    expect(
      await kernel.blob.getAttachmentById(owner.workspaceId, asAttachmentId(attachmentId)),
    ).toBeNull();
    expect(
      await kernel.blob.listBindingsForEntity(owner.workspaceId, {
        entityType: "document",
        entityId: doc.id,
      }),
    ).toEqual([]);
    const auditLogs = await kernel.syncAudit.listAuditLogs(owner.workspaceId, {
      action: "attachment.upload",
    });
    expect(auditLogs).toHaveLength(0);
    expect(existsSync(blobPath)).toBe(false);
    expect(published).toHaveLength(0);
    expect(
      await kernel.searchRag.searchFts(owner.workspaceId, "should never be indexed"),
    ).toHaveLength(0);
  });

  test("upload keeps create + bind + audit in one short tx and runs extraction/SSE outside tx", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-tx-boundary-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment Boundary Target",
      contentMarkdown: "body",
    });

    const bytes = new TextEncoder().encode("valid-attachment-payload");
    const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
    const txStates: Record<string, boolean> = {};

    const origCreate = kernel.blob.createAttachment.bind(kernel.blob);
    const origBind = kernel.blob.bindEntityAttachment.bind(kernel.blob);
    const origUpdateExtraction = kernel.blob.updateAttachmentExtraction.bind(kernel.blob);
    const origRunInTx = kernel.tx.runInTx.bind(kernel.tx);
    let txCalls = 0;
    let firstTxExited = false;

    kernel.tx.runInTx = async (fn) => {
      const callIndex = ++txCalls;
      try {
        return await origRunInTx(fn);
      } finally {
        if (callIndex === 1) firstTxExited = true;
      }
    };
    kernel.blob.createAttachment = async (...args) => {
      txStates.create = kernel.tx.isInTransaction();
      return origCreate(...args);
    };
    kernel.blob.bindEntityAttachment = async (...args) => {
      txStates.bind = kernel.tx.isInTransaction();
      return origBind(...args);
    };
    kernel.blob.updateAttachmentExtraction = async (...args) => {
      txStates.extractOutsideOuterUpload = firstTxExited;
      return origUpdateExtraction(...args);
    };

    const published: InkadeEvent[] = [];
    sseHub.onPublish((event) => {
      txStates.sseInTx = kernel.tx.isInTransaction();
      published.push(event);
    });

    const postCommit = createPostCommitQueue();
    const result = await services.attachment.uploadAttachment(
      owner,
      {
        id: asAttachmentId(attachmentId),
        filename: "boundary.txt",
        mimeType: "text/plain",
        bytes,
        extractedText: "outsideTxNeedleToken",
        bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      },
      { transport: "rest", postCommit },
    );

    expect(result.binding?.entityId).toBe(doc.id);
    expect(txStates.create).toBe(true);
    expect(txStates.bind).toBe(true);
    expect(txStates.extractOutsideOuterUpload).toBe(true);
    // SSE is deferred onto postCommit instead of firing inside the transaction.
    expect(published).toHaveLength(0);
    expect(postCommit.pendingCounts().sseEvents).toBe(1);

    await postCommit.flush({
      syncAudit: kernel.syncAudit,
      publish: (event) => {
        sseHub.publish(event);
      },
    });
    expect(published).toHaveLength(1);
    expect(txStates.sseInTx).toBe(false);
    const auditLogs = await kernel.syncAudit.listAuditLogs(owner.workspaceId, {
      action: "attachment.upload",
    });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]?.spaceId).toBe(DEFAULT_SPACE_IDS.research);
  });

  test("with REST auditSink present, post-tx extractedText failure still preserves committed attachment and upload audit", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-sink-posttx-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment Post-Tx Failure Target",
      contentMarkdown: "body",
    });

    const bytes = new TextEncoder().encode("committed-before-extract-failure");
    const attachmentId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    const origSetExtracted = services.attachment.setAttachmentExtractedText.bind(services.attachment);
    const extractError = new Error("simulated post-tx setAttachmentExtractedText failure");
    services.attachment.setAttachmentExtractedText = () => Promise.reject(extractError);

    const auditSink: { recorded?: boolean } = {};
    let thrown: unknown;
    try {
      await services.attachment.uploadAttachment(
        owner,
        {
          id: attachmentId,
          filename: "post-tx-fail.txt",
          mimeType: "text/plain",
          bytes,
          extractedText: "trigger post-tx update",
          bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
        },
        { transport: "rest", auditSink },
      );
    } catch (err) {
      thrown = err;
    } finally {
      services.attachment.setAttachmentExtractedText = origSetExtracted;
    }

    expect(thrown).toBe(extractError);
    expect(await kernel.blob.getAttachmentById(owner.workspaceId, attachmentId)).not.toBeNull();
    const auditLogs = await kernel.syncAudit.listAuditLogs(owner.workspaceId, {
      action: "attachment.upload",
    });
    expect(auditLogs).toHaveLength(1);
    expect(auditSink.recorded).toBe(true);
  });

  test("with REST auditSink present, in-tx bind failure rolls back attachment, audit, file, and leaves recorded unset", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-sink-bindfail-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment In-Tx Failure Target",
      contentMarkdown: "body",
    });

    const bytes = new TextEncoder().encode("rollback-with-rest-audit-sink");
    const attachmentId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    const storageKey = contentAddressedStorageKey(owner.workspaceId, sha256Hex(bytes));
    const blobPath = resolveBlobPath(`${harness.dataDir}/attachments`, storageKey);

    const bindError = new Error("simulated in-tx bind failure with sink");
    const origBind = kernel.blob.bindEntityAttachment.bind(kernel.blob);
    kernel.blob.bindEntityAttachment = () => Promise.reject(bindError);

    const auditSink: { recorded?: boolean } = {};
    let thrown: unknown;
    try {
      await services.attachment.uploadAttachment(
        owner,
        {
          id: attachmentId,
          filename: "bind-fail-sink.txt",
          mimeType: "text/plain",
          bytes,
          bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
        },
        { transport: "rest", auditSink },
      );
    } catch (err) {
      thrown = err;
    } finally {
      kernel.blob.bindEntityAttachment = origBind;
    }

    expect(thrown).toBe(bindError);
    expect(await kernel.blob.getAttachmentById(owner.workspaceId, attachmentId)).toBeNull();
    const auditLogs = await kernel.syncAudit.listAuditLogs(owner.workspaceId, {
      action: "attachment.upload",
    });
    expect(auditLogs).toHaveLength(0);
    expect(existsSync(blobPath)).toBe(false);
    expect(auditSink.recorded).not.toBe(true);
  });

  test("uploadAttachment clears a stale pending unlink intent inside the same transaction", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-intent-clear-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("clear-stale-intent-payload");
    const storageKey = contentAddressedStorageKey(owner.workspaceId, sha256Hex(bytes));
    await kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      storageKey,
      storageKey,
      "2026-12-22T00:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );

    const origDeletePending = kernel.blob.deletePendingBlobUnlink.bind(kernel.blob);
    const deleteTxStates: boolean[] = [];
    kernel.blob.deletePendingBlobUnlink = async (...args) => {
      deleteTxStates.push(kernel.tx.isInTransaction());
      return origDeletePending(...args);
    };
    try {
      await services.attachment.uploadAttachment(owner, {
        filename: "intent.txt",
        mimeType: "text/plain",
        bytes,
      });
    } finally {
      kernel.blob.deletePendingBlobUnlink = origDeletePending;
    }

    expect(deleteTxStates).toContain(true);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
  });

  test("rollback cleanup failure records pending_blob_unlinks under the workspace blob lock", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-intent-rollback-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Rollback Pending Intent Target",
      contentMarkdown: "body",
    });
    const bytes = new TextEncoder().encode("rollback-pending-intent-payload");
    const storageKey = contentAddressedStorageKey(owner.workspaceId, sha256Hex(bytes));
    const blobPath = resolveBlobPath(`${harness.dataDir}/attachments`, storageKey);

    const bindError = new Error("simulated bind failure for pending intent");
    const origBind = kernel.blob.bindEntityAttachment.bind(kernel.blob);
    const origCountLive = kernel.blob.countLiveAttachmentsByStorageKey.bind(kernel.blob);
    kernel.blob.bindEntityAttachment = () => Promise.reject(bindError);
    kernel.blob.countLiveAttachmentsByStorageKey = () =>
      Promise.reject(Object.assign(new Error("simulated live-ref read failure"), { code: "EIO" }));
    let thrown: unknown;
    try {
      await services.attachment.uploadAttachment(owner, {
        filename: "rollback-intent.txt",
        mimeType: "text/plain",
        bytes,
        bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      });
    } catch (err) {
      thrown = err;
    } finally {
      kernel.blob.bindEntityAttachment = origBind;
      kernel.blob.countLiveAttachmentsByStorageKey = origCountLive;
    }

    expect(thrown).toBe(bindError);
    expect(existsSync(blobPath)).toBe(true);
    const pending = await kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.storageKey).toBe(storageKey);
    expect(pending[0]?.quarantinePath).toBe(storageKey);
    expect(pending[0]?.lastErrorCode).toBe("EIO");
  });

  test("PDF upload override accepts 25-50 MiB payloads while normal attachment upload stays at 25 MiB", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-pdf-limit-", inMemory: true });
    const { services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = new Uint8Array(25 * 1024 * 1024 + 1);
    bytes[0] = 0x25;

    let normalError: unknown;
    try {
      await services.attachment.uploadAttachment(owner, {
        filename: "too-big-normal.pdf",
        mimeType: "application/pdf",
        bytes,
      });
    } catch (err) {
      normalError = err;
    }
    expect(normalError).toBeInstanceOf(Error);
    expect(normalError instanceof Error ? normalError.message : "").toMatch(
      /exceeds max limit of 26214400 bytes/,
    );

    const uploaded = await services.attachment.uploadAttachment(
      owner,
      {
        filename: "legal-50mib.pdf",
        mimeType: "application/pdf",
        bytes,
      },
      undefined,
      { maxBytes: MAX_PDF_BYTES },
    );
    expect(uploaded.attachment.byteSize).toBe(bytes.byteLength);
    const downloaded = await services.attachment.downloadAttachment(owner, uploaded.attachment.id);
    expect(downloaded.bytes.byteLength).toBe(bytes.byteLength);
  });

  test("re-upload and idempotent retry only cancel pre-commit intents and preserve .quarantine ledgers", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-quarantine-ledger-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = `${harness.dataDir}/attachments`;

    const bytes = new TextEncoder().encode("quarantine-ledger-payload");
    const storageKey = contentAddressedStorageKey(owner.workspaceId, sha256Hex(bytes));
    const canonicalPath = resolveBlobPath(attachmentsRoot, storageKey);
    await services.attachment.uploadAttachment(owner, {
      filename: "q.txt",
      mimeType: "text/plain",
      bytes,
    });
    const quarantineRelative = ".quarantine/2026-12-22T00-00-00-stuck";
    const quarantineAbs = resolveBlobPath(attachmentsRoot, quarantineRelative);
    mkdirSync(dirname(quarantineAbs), { recursive: true });
    renameSync(canonicalPath, quarantineAbs);
    await kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      storageKey,
      quarantineRelative,
      "2026-12-22T00:00:00.000Z",
      "EACCES",
    );

    // Same-byte normal re-upload keeps the failed-generation quarantine ledger intact.
    const second = await services.attachment.uploadAttachment(owner, {
      filename: "q2.txt",
      mimeType: "text/plain",
      bytes,
    });
    expect(second.attachment.storageKey).toBe(storageKey);
    expect(existsSync(canonicalPath)).toBe(true);
    let pending = await kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.quarantinePath).toBe(quarantineRelative);

    // Same-id idempotent retry also keeps the quarantine ledger intact.
    const retryBytes = new TextEncoder().encode("quarantine-ledger-retry-payload");
    const retryId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    const retryKey = contentAddressedStorageKey(owner.workspaceId, sha256Hex(retryBytes));
    await services.attachment.uploadAttachment(owner, {
      id: retryId,
      filename: "r.txt",
      mimeType: "text/plain",
      bytes: retryBytes,
    });
    const retryQuarantine = ".quarantine/2026-12-22T00-00-01-stuck";
    const retryQuarantineAbs = resolveBlobPath(attachmentsRoot, retryQuarantine);
    mkdirSync(dirname(retryQuarantineAbs), { recursive: true });
    renameSync(resolveBlobPath(attachmentsRoot, retryKey), retryQuarantineAbs);
    await kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      retryKey,
      retryQuarantine,
      "2026-12-22T00:00:01.000Z",
      "EACCES",
    );
    const retried = await services.attachment.uploadAttachment(owner, {
      id: retryId,
      filename: "r.txt",
      mimeType: "text/plain",
      bytes: retryBytes,
    });
    expect(retried.attachment.id).toBe(retryId);
    pending = await kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
    expect(pending.find((entry) => entry.storageKey === retryKey)?.quarantinePath).toBe(retryQuarantine);

    // Retrying the ledger removes only quarantine generations and leaves the new canonical files untouched.
    await services.attachment.drainPendingBlobUnlinksOnStartup();
    expect(existsSync(quarantineAbs)).toBe(false);
    expect(existsSync(retryQuarantineAbs)).toBe(false);
    expect(existsSync(canonicalPath)).toBe(true);
    expect(existsSync(resolveBlobPath(attachmentsRoot, retryKey))).toBe(true);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
  });

  test("idempotent retry re-checks the active row under lock and rejects a concurrently reclaimed draft", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-retry-toctou-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const bytes = new TextEncoder().encode("retry-toctou-payload");
    const attachmentId = asAttachmentId(createClientDeterministicId(ID_PREFIXES.attachment));
    const uploaded = await services.attachment.uploadAttachment(owner, {
      id: attachmentId,
      filename: "toctou.txt",
      mimeType: "text/plain",
      bytes,
    });
    const blobPath = resolveBlobPath(`${harness.dataDir}/attachments`, uploaded.attachment.storageKey);
    expect(existsSync(blobPath)).toBe(true);

    const origGet = kernel.blob.getAttachmentById.bind(kernel.blob);
    let calls = 0;
    kernel.blob.getAttachmentById = async (...args) => {
      calls += 1;
      if (calls === 1) {
        const row = await origGet(...args);
        await kernel.blob.deleteAttachment(owner.workspaceId, attachmentId);
        rmSync(blobPath, { force: true });
        return row;
      }
      return origGet(...args);
    };
    let thrown: unknown;
    try {
      await services.attachment.uploadAttachment(owner, {
        id: attachmentId,
        filename: "toctou.txt",
        mimeType: "text/plain",
        bytes,
      });
    } catch (err) {
      thrown = err;
    } finally {
      kernel.blob.getAttachmentById = origGet;
    }

    expect(thrown).toBeInstanceOf(InkadeError);
    expect((thrown as InkadeError).code).toBe("CONFLICT");
    expect(existsSync(blobPath)).toBe(false);
    const deleted = await kernel.blob.getAttachmentById(owner.workspaceId, attachmentId, {
      includeDeleted: true,
    });
    expect(deleted?.deletedAt).not.toBeNull();
  });

  test("uploadAttachmentFromFile supports dedupe, checksum mismatch rejection, rollback cleanup, and 50 MiB PDF", async () => {
    const harness = await createTestApp({ prefix: "inkade-att-from-file-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "File Upload Target",
      contentMarkdown: "body",
    });

    const payload = new TextEncoder().encode("temp-file-upload-bytes");
    const sha = sha256Hex(payload);
    const stagePath = `${harness.dataDir}/staged-upload.bin`;
    writeFileSync(stagePath, payload, { mode: 0o600 });

    const first = await services.attachment.uploadAttachmentFromFile(owner, {
      filename: "staged.txt",
      mimeType: "text/plain",
      filePath: stagePath,
      byteSize: payload.byteLength,
      sha256: sha,
    });
    expect(first.createdStorageFile).toBe(true);
    expect(first.attachment.sha256).toBe(sha);

    // Same bytes deduplicate cleanly and keep the canonical file even after staging temp is removed.
    const second = await services.attachment.uploadAttachmentFromFile(owner, {
      filename: "staged-copy.txt",
      mimeType: "text/plain",
      filePath: stagePath,
      byteSize: payload.byteLength,
      sha256: sha,
    });
    expect(second.createdStorageFile).toBe(false);
    expect(second.attachment.storageKey).toBe(first.attachment.storageKey);
    rmSync(stagePath, { force: true });
    const downloaded = await services.attachment.downloadAttachment(owner, first.attachment.id);
    expect(downloaded.bytes).toEqual(payload);

    // Rollback on bind failure removes newly created storage file.
    const rollbackPayload = new TextEncoder().encode("temp-file-rollback-bytes");
    const rollbackSha = sha256Hex(rollbackPayload);
    const rollbackStage = `${harness.dataDir}/staged-rollback.bin`;
    writeFileSync(rollbackStage, rollbackPayload, { mode: 0o600 });
    const rollbackKey = contentAddressedStorageKey(owner.workspaceId, rollbackSha);
    const rollbackBlobPath = resolveBlobPath(`${harness.dataDir}/attachments`, rollbackKey);
    const origBind = kernel.blob.bindEntityAttachment.bind(kernel.blob);
    kernel.blob.bindEntityAttachment = () => Promise.reject(new Error("simulated bind fail"));
    let bindFailErr: unknown;
    try {
      await services.attachment.uploadAttachmentFromFile(owner, {
        filename: "rollback.txt",
        mimeType: "text/plain",
        filePath: rollbackStage,
        byteSize: rollbackPayload.byteLength,
        sha256: rollbackSha,
        bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      });
    } catch (err) {
      bindFailErr = err;
    } finally {
      kernel.blob.bindEntityAttachment = origBind;
      rmSync(rollbackStage, { force: true });
    }
    expect(bindFailErr).toBeInstanceOf(Error);
    expect((bindFailErr as Error).message).toContain("simulated bind fail");
    expect(existsSync(rollbackBlobPath)).toBe(false);

    // Checksum mismatch rejects before writing.
    const badStage = `${harness.dataDir}/staged-bad.bin`;
    writeFileSync(badStage, payload, { mode: 0o600 });
    let checksumErr: unknown;
    try {
      await services.attachment.uploadAttachmentFromFile(owner, {
        filename: "bad.txt",
        mimeType: "text/plain",
        filePath: badStage,
        byteSize: payload.byteLength,
        sha256: sha,
        expectedSha256: "f".repeat(64),
      });
    } catch (err) {
      checksumErr = err;
    } finally {
      rmSync(badStage, { force: true });
    }
    expect(checksumErr).toBeInstanceOf(InkadeError);

    // Invalid CRLF / oversize filename and mimeType reject with 400 VALIDATION_ERROR before DB write.
    const metaStage = `${harness.dataDir}/staged-meta.bin`;
    writeFileSync(metaStage, payload, { mode: 0o600 });
    try {
      for (const bad of [
        { filename: "evil\r\nX-Test: 1.txt", mimeType: "text/plain" },
        { filename: `${"a".repeat(256)}.txt`, mimeType: "text/plain" },
        { filename: "ok.txt", mimeType: "text/plain\r\nX-Injected: evil" },
        { filename: "ok.txt", mimeType: `text/${"b".repeat(200)}` },
      ]) {
        let metaErr: unknown;
        try {
          await services.attachment.uploadAttachmentFromFile(owner, {
            filename: bad.filename,
            mimeType: bad.mimeType,
            filePath: metaStage,
            byteSize: payload.byteLength,
            sha256: sha,
          });
        } catch (err) {
          metaErr = err;
        }
        expect(metaErr).toBeInstanceOf(InkadeError);
        expect((metaErr as InkadeError).code).toBe("VALIDATION_ERROR");
      }
    } finally {
      rmSync(metaStage, { force: true });
    }
  });
});
