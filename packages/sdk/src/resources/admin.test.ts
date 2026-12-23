import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAttachmentId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asEntityAttachmentId,
  asProjectRuleId,
  asSpaceId,
} from "@inkade/core";
import {
  createAttachmentsResource,
  createAuditLogsResource,
  createScopeRulesResource,
  createTokensResource,
  createWorkspaceResource,
} from "./admin.ts";
import { InkadeHttpTransport, type FetchLike } from "../http-transport.ts";
import { FIXED_TEST_ISO, jsonResponse } from "../test-helpers/index.ts";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string | FormData | undefined;
}

function makeRecorder(handler: (request: RecordedRequest) => unknown): {
  readonly fetch: FetchLike;
  readonly requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetch: FetchLike = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const request: RecordedRequest = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      body:
        init?.body instanceof FormData
          ? init.body
          : typeof init?.body === "string"
            ? init.body
            : undefined,
    };
    requests.push(request);
    return Promise.resolve(jsonResponse(handler(request)));
  };
  return { fetch, requests };
}

const ATTACHMENT_RECORD = {
  id: asAttachmentId("att_upload_1"),
  workspaceId: "ws_default",
  mimeType: "text/plain",
  byteSize: 3,
  sha256: "a".repeat(64),
  storageKey: "ws_default/att_upload_1",
  filename: "note.txt",
  createdAt: FIXED_TEST_ISO,
};

describe("SDK admin resources", () => {
  test("attachments upload uses the JSON branch with explicit id/sha256/extractedText and defaults", async () => {
    const { fetch, requests } = makeRecorder(() => ({
      attachment: ATTACHMENT_RECORD,
      downloadUrl: "/api/v1/attachments/att_upload_1/download",
    }));
    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      preferJsonAttachmentUpload: true,
      fetch,
    });
    const attachments = createAttachmentsResource(transport);

    const uploaded = await attachments.upload({
      id: asAttachmentId("att_upload_1"),
      sha256: "a".repeat(64),
      documentId: asDocumentId("doc_upload_1"),
      filename: "note.txt",
      mimeType: "text/plain",
      extractedText: "hello",
      data: new Uint8Array([1, 2, 3]),
    });
    expect(uploaded.attachment.id).toBe(asAttachmentId("att_upload_1"));
    expect(requests[0]?.method).toBe("POST");
    expect(typeof requests[0]?.body).toBe("string");
    const firstBody: unknown = JSON.parse(typeof requests[0]?.body === "string" ? requests[0].body : "{}");
    expect(firstBody).toEqual({
      id: "att_upload_1",
      sha256: "a".repeat(64),
      documentId: "doc_upload_1",
      filename: "note.txt",
      mimeType: "text/plain",
      extractedText: "hello",
      contentBase64: "AQID",
    });

    await attachments.upload({
      filename: "defaults.bin",
      data: new Uint8Array([9]),
    });
    const secondBody: unknown = JSON.parse(
      typeof requests[1]?.body === "string" ? requests[1].body : "{}",
    );
    expect(secondBody).toEqual({
      documentId: null,
      filename: "defaults.bin",
      mimeType: "application/octet-stream",
      contentBase64: "CQ==",
    });
  });

  test("attachments upload uses multipart for non-JSON clients and for Blob payloads", async () => {
    const { fetch, requests } = makeRecorder(() => ({
      attachment: ATTACHMENT_RECORD,
      downloadUrl: "/api/v1/attachments/att_upload_1/download",
    }));

    const multipartTransport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      fetch,
    });
    const multipartAttachments = createAttachmentsResource(multipartTransport);
    await multipartAttachments.upload({
      id: asAttachmentId("att_upload_1"),
      filename: "binary.bin",
      mimeType: "application/octet-stream",
      data: new Uint8Array([4, 5]),
    });
    expect(requests[0]?.body instanceof FormData).toBe(true);
    const firstForm = requests[0]?.body instanceof FormData ? requests[0].body : null;
    expect(firstForm?.get("id")).toBe("att_upload_1");
    expect(firstForm?.get("filename")).toBe("binary.bin");
    expect(firstForm?.get("file")).toBeInstanceOf(Blob);

    const jsonTransportWithBlob = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      preferJsonAttachmentUpload: true,
      fetch,
    });
    const blobAttachments = createAttachmentsResource(jsonTransportWithBlob);
    await blobAttachments.upload({
      filename: "blob.txt",
      data: new Blob(["hi"], { type: "text/plain" }),
    });
    expect(requests[1]?.body instanceof FormData).toBe(true);
  });

  test("tokens, scope rules, workspace, and audit-log resources hit their expected endpoints", async () => {
    const tokenId = asApiTokenId("tok_admin_1");
    const auditLogId = asAuditLogId("aud_admin_1");
    const attachmentId = asAttachmentId("att_list_1");
    const bindingId = asEntityAttachmentId("eat_admin_1");
    const { fetch, requests } = makeRecorder((request) => {
      if (request.url.includes("/tokens/self/revoke")) {
        return { revoked: true, tokenId };
      }
      if (request.url.includes("/tokens")) {
        if (request.method === "GET") return { tokens: [] };
        if (request.url.endsWith("/revoke")) {
          return { token: { id: tokenId, name: "t", revokedAt: FIXED_TEST_ISO } };
        }
        return request.url.endsWith(`/tokens/${tokenId}`)
          ? { token: { id: tokenId, name: "renamed" } }
          : { token: { id: tokenId, name: "created" }, rawToken: "raw_secret" };
      }
      if (request.url.includes("/scope-rules/match")) {
        return { matched: null, matches: [] };
      }
      if (request.url.includes("/scope-rules")) {
        if (request.method === "GET") return { rules: [] };
        if (request.method === "DELETE") return { deleted: true };
        return {
          rule: {
            id: asProjectRuleId("rul_admin_1"),
            name: "rule",
            writableSpaceIds: [],
            readonlySpaceIds: [],
            priority: 0,
          },
        };
      }
      if (request.url.includes("/attachments/cleanup-orphans")) {
        return { deletedCount: 0, freedBytes: 0, deletedIds: [], skippedCount: 0, skippedIds: [] };
      }
      if (request.url.includes("/attachments") && request.url.includes("/bind")) {
        return { binding: { id: bindingId } };
      }
      if (request.url.includes("/attachments") && request.url.includes("/unbind")) {
        return { deleted: true };
      }
      if (request.url.includes("/attachments") && request.url.includes("/extract-text")) {
        return { attachment: { ...ATTACHMENT_RECORD, id: attachmentId } };
      }
      if (request.url.includes("/attachments/") && request.url.includes("/download")) {
        return { ok: true };
      }
      if (request.url.includes("/attachments/")) {
        return { attachment: { ...ATTACHMENT_RECORD, id: attachmentId } };
      }
      if (request.url.includes("/attachments")) {
        return { attachments: [ATTACHMENT_RECORD] };
      }
      if (request.url.includes("/workspace/summary")) {
        return {
          spaces: [],
          inboxCount: 0,
          attentionThreadsCount: 0,
          runningThreadsCount: 0,
          failedThreadsCount: 0,
          waitingThreadsCount: 0,
          unreadDigestDocsCount: 0,
          failedBriefingsCount: 0,
          tags: [],
          dailyActivity: [],
        };
      }
      if (request.url.includes("/workspace/storage-buckets")) {
        return {
          articleCount: 0,
          outlineCount: 0,
          clipCount: 0,
          totalDocumentCount: 0,
          trashedDocumentCount: 0,
          indexedCount: 0,
          attachmentCount: 0,
          attachmentBytes: 0,
          contentBytes: 0,
          totalUsedBytes: 0,
          quotaLimitBytes: 0,
          usedRatio: 0,
          remainingPercent: 100,
          buckets: [],
        };
      }
      if (request.url.includes("/workspace/graph")) {
        return { nodes: [], edges: [] };
      }
      if (request.url.includes("/audit-logs") && request.url.includes("/rollback")) {
        return { reverted: true };
      }
      if (request.url.includes("/audit-logs")) {
        return { auditLogs: [] };
      }
      if (request.url.includes("/audit-batches")) {
        return { batches: [] };
      }
      if (request.url.includes("/audit/batches/") && request.url.endsWith("/rollback-preview")) {
        return {
          batchId: asAuditBatchId("bat_admin_1"),
          actorKinds: ["token"],
          actorNames: ["agent"],
          callerPermission: "write",
          callerDenyHardDelete: true,
          totalEntries: 0,
          reversible: [],
          needsComparison: [],
          irreversible: [],
          skippedAlreadyReversedCount: 0,
          hasCreatedDocuments: false,
          createdDocumentCompensation: null,
          redactedCount: 0,
          canExecuteBatch: false,
          blockingReasonCode: null,
          generatedAt: FIXED_TEST_ISO,
        };
      }
      if (request.url.includes("/audit/batches/")) {
        return { rolledBack: true };
      }
      return { ok: true };
    });
    const transport = new InkadeHttpTransport({ baseUrl: "http://127.0.0.1:4311", fetch });

    const tokens = createTokensResource(transport);
    expect(await tokens.list()).toEqual([]);
    expect((await tokens.create({ name: "agent", scope: { permission: "read", spaceIds: "*" } })).rawToken).toBe("raw_secret");
    expect((await tokens.update(tokenId, { name: "renamed" })).id).toBe(tokenId);
    expect((await tokens.revoke(tokenId)).id).toBe(tokenId);
    expect(await tokens.revokeSelf()).toEqual({ revoked: true, tokenId });

    const rules = createScopeRulesResource(transport);
    expect(await rules.list()).toEqual([]);
    expect(await rules.match({ repoName: "inkade" })).toEqual({ matched: null, matches: [] });
    await rules.create({ matchType: "repo_name", pattern: "inkade", writableSpaceIds: [asSpaceId("spc_a")] });
    const createRuleRequest = requests.find(
      (request) => request.method === "POST" && request.url.endsWith("/api/v1/scope-rules"),
    );
    expect(JSON.parse(typeof createRuleRequest?.body === "string" ? createRuleRequest.body : "{}")).toMatchObject({
      matchType: "repo_name",
      pattern: "inkade",
      writableSpaceIds: ["spc_a"],
      readonlySpaceIds: [],
      priority: 0,
    });
    const ruleId = asProjectRuleId("rul_admin_1");
    await rules.update(ruleId, { priority: 2 });
    await rules.delete(ruleId);

    const attachments = createAttachmentsResource(transport);
    expect(
      (await attachments.list({ entityType: "document", entityId: "doc_1", orphanOnly: true })).length,
    ).toBe(1);
    expect((await attachments.cleanupOrphans([attachmentId])).deletedCount).toBe(0);
    expect(
      (
        await attachments.bindEntity(attachmentId, {
          entityType: "document",
          entityId: "doc_1",
          role: "inline",
        })
      ).id,
    ).toBe(bindingId);
    await attachments.unbindEntity(attachmentId, { entityType: "document", entityId: "doc_1" });
    expect((await attachments.setExtractedText(attachmentId, "text")).id).toBe(attachmentId);
    expect((await attachments.get(attachmentId)).id).toBe(attachmentId);
    expect((await attachments.download(attachmentId)).length).toBeGreaterThan(0);

    const workspace = createWorkspaceResource(transport);
    expect((await workspace.summary()).inboxCount).toBe(0);
    expect((await workspace.storageBuckets()).totalDocumentCount).toBe(0);
    expect(
      await workspace.graph({
        spaceId: asSpaceId("spc_a"),
        entityTypes: ["document"],
        includeSemantic: false,
      }),
    ).toEqual({ nodes: [], edges: [] });

    const audit = createAuditLogsResource(transport);
    expect(await audit.list({ action: "document.create", limit: 5 })).toEqual([]);
    await audit.rollback(auditLogId);
    expect(await audit.listBatches(10)).toEqual([]);
    expect((await audit.previewBatchRollback(asAuditBatchId("bat_admin_1"))).batchId).toBe(
      asAuditBatchId("bat_admin_1"),
    );
    await audit.rollbackBatch(asAuditBatchId("bat_admin_1"));
  });
});
