import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentRecord,
  type Space,
  type SyncMutationEnvelope,
  type SyncPullEntityRecord,
  type SyncPushRequest,
  type SyncPushResponse,
  type Workspace,
} from "@inkade/core";
import { buildSyncMigrationMutationId } from "@inkade/core/pure";
import { MigrationParentCycleError } from "@inkade/migration-core";
import { migrateLocalToRemote } from "../migration-engine.ts";
import { rewriteMarkdownReferences } from "./attachments.ts";
import { LocalToRemoteMigrationError, type MigrationClientLike } from "./types.ts";

const NOW = "2026-12-24T00:00:00.000Z";

function makeSpace(wsId: string, id: string, parentId: string | null, slug: string): Space {
  return {
    id: asSpaceId(id),
    workspaceId: asWorkspaceId(wsId),
    parentId: parentId ? asSpaceId(parentId) : null,
    slug,
    name: slug,
    sortOrder: 0,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    icon: null,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
  };
}

function makeClient(params: {
  readonly wsId: string;
  readonly spaces: Space[];
  readonly docs?: DocumentRecord[];
  readonly capturedEnvelopes?: SyncMutationEnvelope[];
}): MigrationClientLike {
  const ws: Workspace = {
    id: asWorkspaceId(params.wsId),
    slug: params.wsId,
    name: params.wsId,
    ownerUserId: asUserId("usr_test"),
    createdAt: NOW,
    updatedAt: NOW,
  };
  const docs = params.docs ?? [];
  return {
    auth: {
      whoami: () =>
        Promise.resolve({
          workspaceId: ws.id,
          principalKind: "user",
          tokenId: null,
          userId: asUserId("usr_test"),
        }),
    },
    sync: {
      pull: () => {
        const entries: SyncPullEntityRecord[] = [
          {
            entityType: "workspace",
            entityId: ws.id,
            op: "put",
            syncSeq: 1,
            scopeRootType: "workspace",
            scopeRootId: ws.id,
            data: ws,
            spaceId: null,
          },
          ...params.spaces.map((s, i) => ({
            entityType: "space" as const,
            entityId: s.id,
            op: "put" as const,
            syncSeq: i + 2,
            scopeRootType: "space" as const,
            scopeRootId: s.id,
            data: s,
            spaceId: null,
          })),
          ...docs.map((d, i) => ({
            entityType: "document" as const,
            entityId: d.id,
            op: "put" as const,
            syncSeq: params.spaces.length + i + 2,
            scopeRootType: "document" as const,
            scopeRootId: d.id,
            data: d,
            spaceId: d.spaceId,
          })),
        ];
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_del",
          syncEpoch: "ep_del",
          serverCurrentSeq: entries.length,
          scopeHash: "scope_del",
          entries,
          hasMore: false,
          nextCursor: null,
          appliedSeq: entries.length,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      push: (req: SyncPushRequest): Promise<SyncPushResponse> => {
        params.capturedEnvelopes?.push(...req.mutations);
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "space") {
            params.spaces.push(makeSpace(params.wsId, env.op.entityId, env.op.payload.parentId ?? null, env.op.payload.slug ?? "spc"));
          } else if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            docs.push({
              id: env.op.entityId,
              workspaceId: ws.id,
              spaceId: env.op.payload.spaceId,
              kind: env.op.payload.kind,
              visibility: "user",
              title: env.op.payload.title ?? "",
              slug: env.op.payload.slug ?? "doc",
              dailyDate: null,
              excerpt: "",
              tags: [],
              contentMarkdown: env.op.payload.contentMarkdown ?? "",
              contentText: "",
              version: 1,
              pinned: false,
              unreadAgentUpdate: false,
              lastEditedByType: "human",
              trashedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
              trustTier: "owner_authored",
              ownerAttestedAt: null,
              ownerAttestedBy: null,
              ownerAttestedHash: null,
              triage: null,
              icon: null,
              docStatus: null,
              sourceUrl: null,
              sourceMeta: null,
              properties: null,
              trashGeneration: null,
            });
          }
        }
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          syncEpoch: "ep_del",
          serverCurrentSeq: 1,
          results: req.mutations.map((m) => ({ mutationId: m.mutationId, status: "applied" })),
        });
      },
      uploadBlobChunk: () => Promise.reject(new Error("unexpected")),
      getOversizeEntity: () => Promise.reject(new Error("unexpected")),
    },
    attachments: {
      download: () => Promise.reject(new Error("unexpected")),
      upload: () => Promise.reject(new Error("unexpected")),
    },
  };
}

describe("Desktop migration delegation to @inkade/migration-core & @inkade/core/pure", () => {
  test("detects cyclic space parent chains via @inkade/migration-core MigrationParentCycleError", async () => {
    const local = makeClient({
      wsId: "ws_cyc_local",
      spaces: [
        makeSpace("ws_cyc_local", "spc_a_01abcdefghijklmnop", "spc_b_01abcdefghijklmnop", "a"),
        makeSpace("ws_cyc_local", "spc_b_01abcdefghijklmnop", "spc_a_01abcdefghijklmnop", "b"),
      ],
    });
    const remote = makeClient({ wsId: "ws_cyc_remote", spaces: [] });

    const caught = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: local,
      remoteClient: remote,
    }).catch((err: unknown) => err);

    expect(caught).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((caught as LocalToRemoteMigrationError).cause).toBeInstanceOf(MigrationParentCycleError);
  });

  test("emits deterministic mutationIds from buildSyncMigrationMutationId through runMigrationOrchestrator", async () => {
    const runId = "run_core_delegation_1";
    const spcId = "spc_del_01abcdefghijklmnop";
    const docId = asDocumentId("doc_del_01abcdefghijklmnop");
    const captured: SyncMutationEnvelope[] = [];
    const local = makeClient({
      wsId: "ws_del_local",
      spaces: [makeSpace("ws_del_local", spcId, null, "notes")],
      docs: [
        {
          id: docId,
          workspaceId: asWorkspaceId("ws_del_local"),
          spaceId: asSpaceId(spcId),
          kind: "article",
          visibility: "user",
          title: "Delegated",
          slug: "delegated",
          dailyDate: null,
          excerpt: "",
          tags: [],
          contentMarkdown: "Hello",
          contentText: "Hello",
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          icon: null,
          docStatus: null,
          sourceUrl: null,
          sourceMeta: null,
          properties: null,
          trashGeneration: null,
        },
      ],
    });
    const remote = makeClient({ wsId: "ws_del_remote", spaces: [], capturedEnvelopes: captured });

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: runId,
      localClient: local,
      remoteClient: remote,
    });

    expect(result.reconciliation.verified).toBe(true);
    const spaceEnv = captured.find((m) => m.op.op === "object.upsert" && m.op.entityType === "space");
    const docEnv = captured.find((m) => m.op.op === "object.upsert" && m.op.entityType === "document");
    expect(spaceEnv?.mutationId).toBe(
      buildSyncMigrationMutationId({ runId, entityType: "space", entityId: spcId, action: "object.upsert", batchIndex: 0 }),
    );
    expect(docEnv?.mutationId).toBe(
      buildSyncMigrationMutationId({ runId, entityType: "document", entityId: docId, action: "object.upsert", batchIndex: 0 }),
    );
  });

  test("rewrites attachment links and inkade-task fences via @inkade/migration-core while preserving code blocks", () => {
    const idMap = new Map<string, string>([
      ["att_old_1", "att_new_1"],
      ["tsk_old_1", "tsk_new_1"],
    ]);
    const input = [
      "![img](/api/v1/attachments/att_old_1/download)",
      "",
      "```ts",
      "const untouched = \"/api/v1/attachments/att_old_1/download\";",
      "```",
      "",
      "```inkade-task",
      "id: tsk_old_1",
      "display: card",
      "```",
    ].join("\n");

    const rewritten = rewriteMarkdownReferences(input, idMap);
    expect(rewritten).toContain("![img](/api/v1/attachments/att_new_1/download)");
    expect(rewritten).toContain('const untouched = "/api/v1/attachments/att_old_1/download";');
    expect(rewritten).toContain("id: tsk_new_1");
  });

  test("Review #9 P1-F2: rewrites Desktop document Markdown live when an earlier same-tier document is redirected", async () => {
    const spcId = "spc_redir_01abcdefghijklmn";
    const docAId = asDocumentId("doc_redir_a_01abcdefghijkl");
    const docBId = asDocumentId("doc_redir_b_01abcdefghijkl");
    const canonicalDocAId = asDocumentId("doc_redir_canon_01abcdefgh");
    const captured: SyncMutationEnvelope[] = [];
    const baseDoc = (id: ReturnType<typeof asDocumentId>, title: string, contentMarkdown: string): DocumentRecord => ({
      id,
      workspaceId: asWorkspaceId("ws_redir_local"),
      spaceId: asSpaceId(spcId),
      kind: "article",
      visibility: "user",
      title,
      slug: title.toLowerCase(),
      dailyDate: null,
      excerpt: "",
      tags: [],
      contentMarkdown,
      contentText: contentMarkdown,
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    });

    const local = makeClient({
      wsId: "ws_redir_local",
      spaces: [makeSpace("ws_redir_local", spcId, null, "notes")],
      docs: [
        baseDoc(docAId, "DailyA", "Original A"),
        baseDoc(docBId, "NoteB", `See [[${docAId}]] and inkade://doc/${docAId}`),
      ],
    });
    const remoteDocs: DocumentRecord[] = [];
    const remoteBase = makeClient({
      wsId: "ws_redir_remote",
      spaces: [],
      docs: remoteDocs,
      capturedEnvelopes: captured,
    });
    const remote: MigrationClientLike = {
      ...remoteBase,
      sync: {
        ...remoteBase.sync,
        push: async (req) => {
          const baseRes = await remoteBase.sync.push(req);
          return {
            ...baseRes,
            results: req.mutations.map((m) => {
              if (m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === docAId) {
                const inserted = remoteDocs.find((d) => d.id === docAId);
                if (inserted) {
                  remoteDocs.splice(remoteDocs.indexOf(inserted), 1, { ...inserted, id: canonicalDocAId });
                }
                return { mutationId: m.mutationId, status: "redirected", canonicalEntityId: canonicalDocAId };
              }
              return { mutationId: m.mutationId, status: "applied" };
            }),
          };
        },
      },
    };

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: "run_desktop_live_redirect",
      localClient: local,
      remoteClient: remote,
    });

    expect(result.reconciliation.verified).toBe(true);
    const docBEnv = captured.find(
      (m) => m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === docBId,
    );
    expect(docBEnv?.op.op).toBe("object.upsert");
    if (docBEnv && docBEnv.op.op === "object.upsert" && docBEnv.op.entityType === "document") {
      expect(docBEnv.op.payload.contentMarkdown).toBe(
        `See [[${canonicalDocAId}]] and inkade://doc/${canonicalDocAId}`,
      );
    }
  });
});
