import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  asAttachmentId,
  createClientDeterministicId,
  ID_PREFIXES,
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
});
