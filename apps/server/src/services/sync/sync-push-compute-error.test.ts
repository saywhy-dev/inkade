import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPermanentSyncRejectionCode,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import { MarkdownBoundedParseLimitError } from "@inkade/core/compute-lite";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp, type InkadeAppInstance } from "../../app.ts";
import { makeOwnerPrincipal } from "../../test/harness.ts";
import { ComputeJobError } from "../compute/compute-job-runner.ts";
import { COMPUTE_ERROR_CODES } from "../compute/job-protocol.ts";
import {
  buildScopedIdempotencyClientKey,
  mapMutationErrorToRejectedResult,
} from "./sync-push-aliases.ts";

describe("Sync Push prepare() ComputeJobError & MarkdownBoundedParseLimitError boundaries", () => {
  const tempDirs: string[] = [];
  const apps: InkadeAppInstance[] = [];

  afterEach(() => {
    while (apps.length > 0) {
      apps.pop()?.close();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function startInProcessApp() {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sync-compute-err-"));
    tempDirs.push(dir);
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: true,
    });
    apps.push(instance);
    const client = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return instance.fetch(req);
      },
    });
    return { instance, client };
  }

  async function uploadBlob(
    client: ReturnType<typeof createInkadeClient>,
    markdown: string,
  ): Promise<string> {
    const bytes = new TextEncoder().encode(markdown);
    const sha = sha256Hex(bytes);
    const totalChunks = Math.ceil(bytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES);
    for (let idx = 0; idx < totalChunks; idx += 1) {
      const start = idx * SYNC_BLOB_CHUNK_MAX_BYTES;
      const chunk = bytes.slice(start, Math.min(bytes.byteLength, start + SYNC_BLOB_CHUNK_MAX_BYTES));
      const res = await client.sync.uploadBlobChunk(sha, idx, totalChunks, chunk);
      if (idx === totalChunks - 1) expect(res.complete).toBe(true);
    }
    return sha;
  }

  function makeDocUpsert(
    clientId: string,
    clientSeq: number,
    mutationId: string,
    docId: ReturnType<typeof asDocumentId>,
    payload:
      | { readonly title: string; readonly contentMarkdown: string }
      | { readonly title: string; readonly contentBlobSha256: string },
    groupId?: string,
  ): SyncMutationEnvelope {
    const meta = {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article" as const,
      title: payload.title,
      tags: [] as string[],
      pinned: false,
    };
    return {
      mutationId,
      clientId,
      clientSeq,
      partitionKey: `doc:${docId}`,
      createdAt: new Date().toISOString(),
      ...(groupId !== undefined ? { groupId } : {}),
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload:
          "contentBlobSha256" in payload
            ? { ...meta, contentBlobSha256: payload.contentBlobSha256 }
            : { ...meta, contentMarkdown: payload.contentMarkdown },
      },
    };
  }

  async function postPush(
    instance: InkadeAppInstance,
    clientId: string,
    mutations: readonly SyncMutationEnvelope[],
  ): Promise<{ readonly status: number; readonly results: readonly SyncPushMutationResult[] }> {
    const res = await instance.fetch(
      new Request("http://inkade.test/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          clientId,
          mutations,
        }),
      }),
    );
    const body = (await res.json()) as { readonly results: readonly SyncPushMutationResult[] };
    return { status: res.status, results: body.results };
  }

  test("mapMutationErrorToRejectedResult maps MarkdownBoundedParseLimitError to retryable SERVICE_UNAVAILABLE", () => {
    const op: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "document",
      entityId: asDocumentId("doc_md_limit"),
      transition: "trash",
    };
    const err = new MarkdownBoundedParseLimitError({
      utf8Bytes: 650_000,
      maxUnboundedBytes: 512 * 1024,
      reason: "bounded-plan-unavailable",
    });
    const res = mapMutationErrorToRejectedResult("mut_md_limit", op, err);
    expect(res.status).toBe("rejected");
    if (res.status === "rejected") {
      expect(res.errorCode).toBe("SERVICE_UNAVAILABLE");
      expect(isPermanentSyncRejectionCode(res.errorCode)).toBe(false);
      expect(res.errorMessage).toContain("bounded-plan-unavailable");
    }
  });

  test("mixed batch isolates 630 KiB unclosed <pre> blob failure without 503 or dropping sibling receipts", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;
    const owner = makeOwnerPrincipal();
    const clientId = "cli_mixed_pre_630k";
    const idempotencyKey = buildScopedIdempotencyClientKey(owner, clientId);

    const unclosedPre = `<pre>\n${"unclosed pre line\n".repeat(Math.ceil((630 * 1024) / 18))}`;
    const badSha = await uploadBlob(client, unclosedPre);

    const doc1Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const doc2Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const doc3Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    const pushed = await postPush(instance, clientId, [
      makeDocUpsert(clientId, 1, "mut_ok_1", doc1Id, { title: "Ok 1", contentMarkdown: "First healthy doc" }),
      makeDocUpsert(clientId, 2, "mut_630k_pre", doc2Id, { title: "Bad 630k", contentBlobSha256: badSha }),
      makeDocUpsert(clientId, 3, "mut_ok_3", doc3Id, { title: "Ok 3", contentMarkdown: "Third healthy doc" }),
    ]);

    expect(pushed.status).toBe(200);
    expect(pushed.results).toHaveLength(3);
    expect(pushed.results[0]?.status).toBe("applied");
    expect(pushed.results[1]?.status).toBe("rejected");
    if (pushed.results[1]?.status === "rejected") {
      expect(pushed.results[1].errorCode).toBe("SERVICE_UNAVAILABLE");
    }
    expect(pushed.results[2]?.status).toBe("applied");

    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc1Id)).not.toBeNull();
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc2Id)).toBeNull();
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc3Id)).not.toBeNull();

    expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, idempotencyKey, "mut_ok_1")).not.toBeNull();
    expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, idempotencyKey, "mut_630k_pre")).toBeNull();
    expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, idempotencyKey, "mut_ok_3")).not.toBeNull();
  });

  test("atomic group rolls back sibling when 630 KiB unclosed <pre> blob hits COMPUTE_RESOURCE_LIMIT", async () => {
    const { instance, client } = startInProcessApp();
    await instance.ready;
    const owner = makeOwnerPrincipal();
    const clientId = "cli_group_pre_630k";
    const idempotencyKey = buildScopedIdempotencyClientKey(owner, clientId);

    const unclosedPre = `<pre>\n${"unclosed pre line\n".repeat(Math.ceil((630 * 1024) / 18))}`;
    const badSha = await uploadBlob(client, unclosedPre);

    const doc1Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const doc2Id = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    const pushed = await postPush(instance, clientId, [
      makeDocUpsert(clientId, 1, "mut_grp_1", doc1Id, { title: "Group Ok", contentMarkdown: "Should rollback" }, "grp_pre_630k"),
      makeDocUpsert(clientId, 2, "mut_grp_2_pre", doc2Id, { title: "Group Bad", contentBlobSha256: badSha }, "grp_pre_630k"),
    ]);

    expect(pushed.status).toBe(200);
    expect(pushed.results).toHaveLength(2);
    expect(pushed.results[0]?.status).toBe("rejected");
    expect(pushed.results[0]?.errorCode).toBe("GROUP_ABORTED");
    expect(pushed.results[1]?.status).toBe("rejected");
    expect(pushed.results[1]?.errorCode).toBe("SERVICE_UNAVAILABLE");

    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc1Id)).toBeNull();
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc2Id)).toBeNull();
    expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, idempotencyKey, "mut_grp_1")).toBeNull();
    expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, idempotencyKey, "mut_grp_2_pre")).toBeNull();
  });

  test("COMPUTE_OOM in prepare() yields PAYLOAD_TOO_LARGE for single mutation and GROUP_ABORTED + PAYLOAD_TOO_LARGE for group", async () => {
    const { instance } = startInProcessApp();
    await instance.ready;
    const owner = makeOwnerPrincipal();
    const origParse = instance.services.computeJobRunner.parseDocument.bind(instance.services.computeJobRunner);
    instance.services.computeJobRunner.parseDocument = (markdown, options) => {
      if (markdown.includes("TRIGGER_OOM")) {
        return Promise.reject(
          new ComputeJobError(COMPUTE_ERROR_CODES.Oom, "simulated child oom", {
            retryable: false,
            exitCode: 137,
          }),
        );
      }
      return origParse(markdown, options);
    };

    try {
      const singleClient = "cli_oom_single";
      const singleKey = buildScopedIdempotencyClientKey(owner, singleClient);
      const singleId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const singleRes = await postPush(instance, singleClient, [
        makeDocUpsert(singleClient, 1, "mut_oom_single", singleId, {
          title: "OOM Single",
          contentMarkdown: "TRIGGER_OOM body",
        }),
      ]);
      expect(singleRes.status).toBe(200);
      expect(singleRes.results).toHaveLength(1);
      expect(singleRes.results[0]?.status).toBe("rejected");
      if (singleRes.results[0]?.status === "rejected") {
        expect(singleRes.results[0].errorCode).toBe("PAYLOAD_TOO_LARGE");
        expect(isPermanentSyncRejectionCode(singleRes.results[0].errorCode)).toBe(true);
      }
      expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, singleId)).toBeNull();
      expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, singleKey, "mut_oom_single")).toBeNull();

      const groupClient = "cli_oom_group";
      const groupKey = buildScopedIdempotencyClientKey(owner, groupClient);
      const okId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const oomId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const groupRes = await postPush(instance, groupClient, [
        makeDocUpsert(groupClient, 1, "mut_oom_grp_ok", okId, { title: "Group Sibling", contentMarkdown: "healthy" }, "grp_oom"),
        makeDocUpsert(groupClient, 2, "mut_oom_grp_bad", oomId, { title: "Group OOM", contentMarkdown: "TRIGGER_OOM body" }, "grp_oom"),
      ]);
      expect(groupRes.status).toBe(200);
      expect(groupRes.results).toHaveLength(2);
      expect(groupRes.results[0]?.status).toBe("rejected");
      expect(groupRes.results[0]?.errorCode).toBe("GROUP_ABORTED");
      expect(groupRes.results[1]?.status).toBe("rejected");
      expect(groupRes.results[1]?.errorCode).toBe("PAYLOAD_TOO_LARGE");
      expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, okId)).toBeNull();
      expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, oomId)).toBeNull();
      expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, groupKey, "mut_oom_grp_ok")).toBeNull();
      expect(await instance.kernel.syncAudit.getAppliedMutation(owner.workspaceId, groupKey, "mut_oom_grp_bad")).toBeNull();
    } finally {
      instance.services.computeJobRunner.parseDocument = origParse;
    }
  });
});
