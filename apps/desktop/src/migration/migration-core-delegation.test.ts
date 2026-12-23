import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asObjectId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type DocumentRecord,
  type ObjectRecord,
  type ObjectTypeRecord,
  type OutlineNode,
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
import { InMemoryMigrationCheckpointStore } from "./checkpoint.ts";
import { flushDeferredAssetAnnotations, pushDocumentAssetTier } from "./tiers-class-b.ts";
import { LocalToRemoteMigrationError, type MigrationClientLike, type MigrationContext } from "./types.ts";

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
  readonly outlineNodes?: OutlineNode[];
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
  const outlineNodes = params.outlineNodes ?? [];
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
          ...outlineNodes.map((n, i) => ({
            entityType: "outline_node" as const,
            entityId: n.id,
            op: "put" as const,
            syncSeq: params.spaces.length + docs.length + i + 2,
            scopeRootType: "document" as const,
            scopeRootId: n.documentId,
            data: n,
            spaceId: null,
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
        const results = req.mutations.map((env) => {
          if (env.op.op === "object.upsert" && env.op.entityType === "space") {
            params.spaces.push(makeSpace(params.wsId, env.op.entityId, env.op.payload.parentId ?? null, env.op.payload.slug ?? "spc"));
            return { mutationId: env.mutationId, status: "applied" as const, newVersion: 1 };
          }
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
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
              properties: env.op.payload.properties ?? null,
              trashGeneration: null,
            });
            return { mutationId: env.mutationId, status: "applied" as const, newVersion: 1 };
          }
          if (env.op.op === "prose.patch") {
            const docId = env.op.documentId;
            const foundIdx = docs.findIndex((d) => d.id === docId);
            if (foundIdx >= 0) {
              const existing = docs[foundIdx]!;
              const nextVersion = existing.version + 1;
              docs[foundIdx] = {
                ...existing,
                version: nextVersion,
                contentMarkdown: env.op.contentMarkdown ?? existing.contentMarkdown,
                contentText: env.op.contentMarkdown ?? existing.contentText,
              };
              return { mutationId: env.mutationId, status: "applied" as const, newVersion: nextVersion };
            }
          } else if (env.op.op === "outline.batch") {
            for (const sub of env.op.operations) {
              if (sub.op === "create" && sub.id) {
                outlineNodes.push({
                  id: asOutlineNodeId(sub.id),
                  documentId: env.op.entityId,
                  parentNodeId: sub.parentNodeId ? asOutlineNodeId(sub.parentNodeId) : null,
                  orderKey: sub.orderKey ?? "a0",
                  contentMarkdown: sub.contentMarkdown,
                  contentText: sub.contentMarkdown,
                  checked: sub.checked ?? null,
                  collapsed: sub.collapsed ?? false,
                  authorType: "human",
                  authorId: null,
                  sourceBindingId: null,
                  mirrorOfNodeId: sub.mirrorOfNodeId ? asOutlineNodeId(sub.mirrorOfNodeId) : null,
                  embeddedEntity: sub.embeddedEntity ?? null,
                  createdAt: NOW,
                  updatedAt: NOW,
                  deletedAt: null,
                  noteMarkdown: sub.noteMarkdown ?? "",
                  noteText: sub.noteMarkdown ?? "",
                  mirrorCount: null,
                  rolledOverToDocId: null,
                });
              }
            }
          }
          return { mutationId: env.mutationId, status: "applied" as const };
        });
        return Promise.resolve({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          syncEpoch: "ep_del",
          serverCurrentSeq: 1,
          results,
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

  test("Review #10 P1-1/P1-3: rewrites forward-referencing Desktop doc on redirect without double-counting, and replays deferred PDF annotations on resume", async () => {
    const spcId = "spc_fwd_01abcdefghijklmnop";
    const docAId = asDocumentId("doc_fwd_a_01abcdefghijklmn");
    const docZId = asDocumentId("doc_fwd_z_01abcdefghijklmn");
    const canonicalDocZId = asDocumentId("doc_fwd_canon_z_01abcdefgh");
    const captured: SyncMutationEnvelope[] = [];
    const makeDocRec = (id: ReturnType<typeof asDocumentId>, title: string, contentMarkdown: string): DocumentRecord => ({
      id,
      workspaceId: asWorkspaceId("ws_fwd_local"),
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
      wsId: "ws_fwd_local",
      spaces: [makeSpace("ws_fwd_local", spcId, null, "notes")],
      docs: [
        // doc_fwd_a sorts BEFORE doc_fwd_z and forward-references doc_fwd_z!
        makeDocRec(docAId, "ForwardA", `Links ahead to [[${docZId}]]`),
        makeDocRec(docZId, "TargetZ", "Target body"),
      ],
    });
    const remoteDocs: DocumentRecord[] = [];
    const remoteBase = makeClient({
      wsId: "ws_fwd_remote",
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
              if (m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === docZId) {
                const inserted = remoteDocs.find((d) => d.id === docZId);
                if (inserted) {
                  remoteDocs.splice(remoteDocs.indexOf(inserted), 1, { ...inserted, id: canonicalDocZId });
                }
                return { mutationId: m.mutationId, status: "redirected", canonicalEntityId: canonicalDocZId };
              }
              return { mutationId: m.mutationId, status: "applied" };
            }),
          };
        },
      },
    };

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: "run_desktop_fwd_redirect",
      localClient: local,
      remoteClient: remote,
    });

    expect(result.reconciliation.verified).toBe(true);
    expect(result.migratedEntitiesByType.documents).toBe(2);
    const docAUpserts = captured.filter(
      (m) => m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === docAId,
    );
    expect(docAUpserts).toHaveLength(1);
    const docAPatches = captured.filter(
      (m) => m.op.op === "prose.patch" && m.op.documentId === docAId,
    );
    expect(docAPatches).toHaveLength(1);
    const patchOp = docAPatches[0]!.op;
    if (patchOp.op === "prose.patch") {
      expect(patchOp.contentMarkdown).toBe(`Links ahead to [[${canonicalDocZId}]]`);
      expect(patchOp.referencedAttachmentIds).toEqual([]);
    }
    expect(remoteDocs.find((d) => d.id === docAId)?.contentMarkdown).toBe(
      `Links ahead to [[${canonicalDocZId}]]`,
    );

    // Review #10 P1-3: Resume after PDF asset upload completed (but before annotation flush) still replays annotations.
    const assetLocalId = "ast_resume_asset_1";
    const assetRemoteId = "ast_remote_asset_1";
    const annId = asPdfAnnotationId("ann_resume_ann_1");
    const companionDocId = asDocumentId("doc_pdf_comp_1");
    const uploadMutId = buildSyncMigrationMutationId({
      entityType: "document_asset",
      entityId: assetLocalId,
      action: "upload",
    });
    const pushedAnnEnvelopes: SyncMutationEnvelope[] = [];
    const mockCtx = {
      nowIso: NOW,
      warnings: [],
      input: {
        remoteClient: {
          pdf: { upload: () => Promise.reject(new Error("should not re-upload completed PDF asset")) },
          sync: {
            push: (req: SyncPushRequest): Promise<SyncPushResponse> => {
              pushedAnnEnvelopes.push(...req.mutations);
              return Promise.resolve({
                protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                workspaceSchemaVersion: 1,
                syncEpoch: "ep_resume",
                serverCurrentSeq: 1,
                results: req.mutations.map((m) => ({ mutationId: m.mutationId, status: "applied" })),
              });
            },
          },
        },
      },
      localBundle: {
        documentAssets: [
          {
            id: assetLocalId,
            assetKind: "pdf",
            attachmentId: asAttachmentId("att_pdf_1"),
            companionDocumentId: null,
            filename: "paper.pdf",
            mimeType: "application/pdf",
            annotations: [
              {
                id: annId,
                noteNodeId: null,
                page: 1,
                rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
                quote: "Key quote",
                color: "amber",
              },
            ],
          },
        ],
      },
      state: {
        clientId: "cli_resume_pdf",
        nextClientSeq: 10,
        idMap: new Map<string, string>([
          [assetLocalId, assetRemoteId],
          [`asset_doc:${assetLocalId}`, companionDocId],
        ]),
        completedMutationIds: new Set<string>([uploadMutId]),
        expectedRemoteIdsByType: new Map<string, Set<string>>(),
        writtenEntityIdsByType: new Map<string, Set<string>>(),
        pushedCountByType: new Map<string, number>(),
      },
    } as unknown as MigrationContext;

    const resumedAssetTier = await pushDocumentAssetTier(mockCtx, { deferAnnotations: true });
    expect(resumedAssetTier.migrated).toBe(1);
    expect(resumedAssetTier.deferredAnnotations).toHaveLength(1);
    await flushDeferredAssetAnnotations(mockCtx, resumedAssetTier.deferredAnnotations);
    expect(pushedAnnEnvelopes).toHaveLength(1);
    expect(pushedAnnEnvelopes[0]?.op.op).toBe("object.upsert");
    expect(pushedAnnEnvelopes[0]?.clientSeq).toBe(10);
  });

  test("Review #12 P1-1: counts all 101 outline nodes across 2 outline.batch ops for a single document", async () => {
    const spcId = "spc_out101_01abcdefghijkl";
    const docId = asDocumentId("doc_out101_01abcdefghijkl");
    const outlineDoc: DocumentRecord = {
      id: docId,
      workspaceId: asWorkspaceId("ws_out101_local"),
      spaceId: asSpaceId(spcId),
      kind: "outline",
      visibility: "user",
      title: "Large Outline",
      slug: "large-outline",
      dailyDate: null,
      excerpt: "",
      tags: [],
      contentMarkdown: "",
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
    };
    const nodes: OutlineNode[] = Array.from({ length: 101 }, (_, idx) => {
      const padded = String(idx).padStart(3, "0");
      return {
        id: asOutlineNodeId(`nod_out101_${padded}000000000000`),
        documentId: docId,
        parentNodeId: null,
        orderKey: `a${padded}`,
        contentMarkdown: `Node ${idx + 1}`,
        contentText: `Node ${idx + 1}`,
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        mirrorOfNodeId: null,
        embeddedEntity: null,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorCount: null,
        rolledOverToDocId: null,
      };
    });

    const captured: SyncMutationEnvelope[] = [];
    const local = makeClient({
      wsId: "ws_out101_local",
      spaces: [makeSpace("ws_out101_local", spcId, null, "notes")],
      docs: [outlineDoc],
      outlineNodes: nodes,
    });
    const remote = makeClient({
      wsId: "ws_out101_remote",
      spaces: [],
      capturedEnvelopes: captured,
    });

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: "run_desktop_outline_101",
      localClient: local,
      remoteClient: remote,
    });

    const batchEnvs = captured.filter((m) => m.op.op === "outline.batch");
    expect(batchEnvs).toHaveLength(2);
    expect(result.migratedEntitiesByType.outlineNodes).toBe(101);
    expect(result.reconciliation.verified).toBe(true);
  });

  test("Review #12-R2 R2-1 & R2-4: uploads rewritten oversize blob before prose.patch and skips redundant sourceMeta:null patch", async () => {
    const spcId = "spc_ovr_01abcdefghijklmnop";
    const bigDocId = asDocumentId("doc_ovr_a_01abcdefghijklmn");
    const targetDocId = asDocumentId("doc_ovr_z_01abcdefghijklmn");
    const canonicalTargetId = asDocumentId("doc_ovr_canon_z_01abcdefgh");
    const filler = "x".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 2048);
    const initialBody = `${filler}\nSee [[${targetDocId}]]`;
    const initialSha = sha256Hex(new TextEncoder().encode(initialBody));
    const expectedRewrittenBody = `${filler}\nSee [[${canonicalTargetId}]]`;
    const expectedRewrittenSha = sha256Hex(new TextEncoder().encode(expectedRewrittenBody));

    const makeDoc = (id: ReturnType<typeof asDocumentId>, title: string, contentMarkdown: string): DocumentRecord => ({
      id,
      workspaceId: asWorkspaceId("ws_ovr_local"),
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
      wsId: "ws_ovr_local",
      spaces: [makeSpace("ws_ovr_local", spcId, null, "notes")],
      docs: [
        makeDoc(bigDocId, "OversizeA", initialBody),
        makeDoc(targetDocId, "TargetZ", "Daily body"),
      ],
    });
    const remoteDocs: DocumentRecord[] = [];
    const captured: SyncMutationEnvelope[] = [];
    const eventLog: string[] = [];
    const blobChunksBySha = new Map<string, Map<number, Uint8Array>>();
    const remoteBase = makeClient({
      wsId: "ws_ovr_remote",
      spaces: [],
      docs: remoteDocs,
      capturedEnvelopes: captured,
    });
    const remote: MigrationClientLike = {
      ...remoteBase,
      sync: {
        ...remoteBase.sync,
        uploadBlobChunk: (sha, chunkIndex, totalChunks, bytes) => {
          let chunks = blobChunksBySha.get(sha);
          if (!chunks) {
            chunks = new Map<number, Uint8Array>();
            blobChunksBySha.set(sha, chunks);
          }
          chunks.set(chunkIndex, bytes.slice());
          if (chunks.size === totalChunks) eventLog.push(`upload:${sha}`);
          return Promise.resolve({
            sha256: sha,
            chunkIndex,
            totalChunks,
            complete: chunks.size === totalChunks,
            receivedChunks: chunks.size,
            byteSize: bytes.byteLength,
          });
        },
        push: async (req) => {
          for (const env of req.mutations) {
            if (env.op.op === "object.upsert" && env.op.entityType === "document" && env.op.payload.contentBlobSha256) {
              eventLog.push(`upsert:${env.op.payload.contentBlobSha256}`);
              expect(blobChunksBySha.has(env.op.payload.contentBlobSha256)).toBe(true);
            } else if (env.op.op === "prose.patch" && env.op.contentBlobSha256) {
              eventLog.push(`prose_patch:${env.op.contentBlobSha256}`);
              expect(blobChunksBySha.has(env.op.contentBlobSha256)).toBe(true);
            }
          }
          const baseRes = await remoteBase.sync.push(req);
          return {
            ...baseRes,
            results: req.mutations.map((m) => {
              if (m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === targetDocId) {
                const inserted = remoteDocs.find((d) => d.id === targetDocId);
                if (inserted) {
                  remoteDocs.splice(remoteDocs.indexOf(inserted), 1, { ...inserted, id: canonicalTargetId });
                }
                return { mutationId: m.mutationId, status: "redirected", canonicalEntityId: canonicalTargetId };
              }
              return { mutationId: m.mutationId, status: "applied", newVersion: 1 };
            }),
          };
        },
      },
    };

    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: "run_desktop_r21_oversize_redirect",
      localClient: local,
      remoteClient: remote,
    });

    expect(result.reconciliation.verified).toBe(true);
    expect(eventLog.indexOf(`upload:${initialSha}`)).toBeGreaterThanOrEqual(0);
    expect(eventLog.indexOf(`upload:${initialSha}`)).toBeLessThan(eventLog.indexOf(`upsert:${initialSha}`));
    expect(eventLog.indexOf(`upload:${expectedRewrittenSha}`)).toBeGreaterThanOrEqual(0);
    expect(eventLog.indexOf(`upload:${expectedRewrittenSha}`)).toBeLessThan(eventLog.indexOf(`prose_patch:${expectedRewrittenSha}`));

    const rewrittenChunks = blobChunksBySha.get(expectedRewrittenSha);
    expect(rewrittenChunks).toBeDefined();
    const sortedBytes = [...rewrittenChunks!.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    const totalLen = sortedBytes.reduce((sum, b) => sum + b.byteLength, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of sortedBytes) { merged.set(part, offset); offset += part.byteLength; }
    const decoded = new TextDecoder().decode(merged);
    expect(decoded).toContain(`[[${canonicalTargetId}]]`);
    expect(decoded).not.toContain(targetDocId);

    const prosePatches = captured.filter((m) => m.op.op === "prose.patch" && m.op.documentId === bigDocId);
    expect(prosePatches).toHaveLength(1);
    if (prosePatches[0]?.op.op === "prose.patch") {
      expect(prosePatches[0].op.contentBlobSha256).toBe(expectedRewrittenSha);
    }
    // R2-4 supplemental: doc with sourceMeta: null and unchanged spaceId/properties must not emit a redundant object.patch.
    const metaPatches = captured.filter((m) => m.op.op === "object.patch" && m.op.entityType === "document" && m.op.entityId === bigDocId);
    expect(metaPatches).toHaveLength(0);
  });

  test("Review #12-R2 R2-4: custom object referencing redirected Daily ID is detected and rewritten on crash-resume", async () => {
    const spcId = asSpaceId("spc_cus_01abcdefghijklmnop");
    const dailyId = asDocumentId("doc_cus_daily_01abcdefghij");
    const canonicalDailyId = asDocumentId("doc_cus_canon_01abcdefghij");
    const customObjId = asObjectId("obj_cus_ref_01abcdefghijkl");
    const customType = "custom:meeting_note" as const;
    const objectTypeDef: ObjectTypeRecord = {
      typeId: customType,
      workspaceId: asWorkspaceId("ws_cus_local"),
      name: "Meeting Note",
      pluralName: "Meeting Notes",
      icon: null,
      description: "",
      capabilities: [],
      defaultLayout: "table",
      builtIn: false,
      allowAgentWrite: false,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };
    const customObj: ObjectRecord = {
      id: customObjId,
      typeId: customType,
      workspaceId: asWorkspaceId("ws_cus_local"),
      spaceId: spcId,
      parentId: null,
      title: "Standup",
      summary: `Recap of [[${dailyId}]]`,
      icon: null,
      coverBlobId: null,
      trustTier: "owner_authored",
      visibility: "user",
      data: { dailyRef: dailyId },
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      version: 1,
      syncSeq: 1,
      trashedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const dailyDoc: DocumentRecord = {
      id: dailyId,
      workspaceId: asWorkspaceId("ws_cus_local"),
      spaceId: spcId,
      kind: "article",
      visibility: "user",
      title: "2026-04-20",
      slug: "2026-04-20",
      dailyDate: "2026-04-20",
      excerpt: "",
      tags: [],
      contentMarkdown: "Daily body",
      contentText: "Daily body",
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
    };

    const makeCustomClient = (
      wsId: string,
      spaces: Space[],
      objectTypes: ObjectTypeRecord[],
      docs: DocumentRecord[],
      customObjects: ObjectRecord[],
      captured?: SyncMutationEnvelope[],
      hooks?: {
        readonly failOnRewrite?: () => boolean;
        readonly redirectDaily?: boolean;
      },
    ): MigrationClientLike => {
      const base = makeClient({
        wsId,
        spaces,
        docs,
        ...(captured ? { capturedEnvelopes: captured } : {}),
      });
      const ws: Workspace = { id: asWorkspaceId(wsId), slug: wsId, name: wsId, ownerUserId: asUserId("usr_test"), createdAt: NOW, updatedAt: NOW };
      return {
        ...base,
        sync: {
          ...base.sync,
          pull: async (req) => {
            const pulled = await base.sync.pull(req);
            const extra: SyncPullEntityRecord[] = [
              ...objectTypes.map((ot, i) => ({
                entityType: "object_type" as const, entityId: ot.typeId, op: "put" as const,
                syncSeq: 100 + i, scopeRootType: "workspace" as const, scopeRootId: ws.id, data: ot, spaceId: null,
              })),
              ...customObjects.map((o, i) => ({
                entityType: o.typeId, entityId: o.id, op: "put" as const,
                syncSeq: 200 + i, scopeRootType: o.typeId, scopeRootId: o.id, data: o, spaceId: o.spaceId,
              })),
            ];
            return { ...pulled, entries: [...pulled.entries, ...extra], serverCurrentSeq: pulled.entries.length + extra.length };
          },
          push: async (req) => {
            if (
              req.mutations.some(
                (m) =>
                  m.op.op === "object.upsert" &&
                  m.op.entityType === customType &&
                  JSON.stringify(m.op.payload).includes(canonicalDailyId),
              ) &&
              hooks?.failOnRewrite?.()
            ) {
              throw new Error("simulated crash before redirect_rewrite");
            }
            const res = await base.sync.push(req);
            for (const env of req.mutations) {
              const op = env.op;
              if (op.op === "object.upsert" && op.entityType === "object_type") {
                const typeId = op.entityId;
                objectTypes.splice(0, objectTypes.length, ...objectTypes.filter((t) => t.typeId !== typeId), {
                  ...objectTypeDef, workspaceId: ws.id, typeId,
                });
              } else if (op.op === "object.upsert" && op.entityType === customType) {
                const objId = op.entityId;
                const nextObj: ObjectRecord = {
                  ...customObj, workspaceId: ws.id, id: objId,
                  summary: op.payload.summary ?? "",
                  data: op.payload.data ?? {},
                };
                const existingIdx = customObjects.findIndex((o) => o.id === objId);
                if (existingIdx >= 0) customObjects[existingIdx] = nextObj;
                else customObjects.push(nextObj);
              }
            }
            return {
              ...res,
              results: req.mutations.map((m) => {
                if (hooks?.redirectDaily && m.op.op === "object.upsert" && m.op.entityType === "document" && m.op.entityId === dailyId) {
                  const idx = docs.findIndex((d) => d.id === dailyId);
                  if (idx >= 0) docs[idx] = { ...docs[idx]!, id: canonicalDailyId };
                  return { mutationId: m.mutationId, status: "redirected", canonicalEntityId: canonicalDailyId };
                }
                return { mutationId: m.mutationId, status: "applied", newVersion: 1 };
              }),
            };
          },
        },
      };
    };

    const local = makeCustomClient("ws_cus_local", [makeSpace("ws_cus_local", spcId, null, "notes")], [objectTypeDef], [dailyDoc], [customObj]);
    const remoteSpaces: Space[] = [];
    const remoteTypes: ObjectTypeRecord[] = [];
    const remoteDocs: DocumentRecord[] = [];
    const remoteCustomObjects: ObjectRecord[] = [];
    const captured: SyncMutationEnvelope[] = [];
    let shouldFailRewrite = true;
    const remote = makeCustomClient("ws_cus_remote", remoteSpaces, remoteTypes, remoteDocs, remoteCustomObjects, captured, {
      failOnRewrite: () => {
        if (shouldFailRewrite) { shouldFailRewrite = false; return true; }
        return false;
      },
      redirectDaily: true,
    });
    const checkpointStore = new InMemoryMigrationCheckpointStore();

    const firstErr = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: "run_desktop_r24_custom_resume",
      checkpointStore,
      localClient: local,
      remoteClient: remote,
    }).catch((err: unknown) => err);
    expect(firstErr).toBeInstanceOf(LocalToRemoteMigrationError);
    // Before resume, remote custom object still had stale Daily ID.
    expect(remoteCustomObjects[0]?.data).toEqual({ dailyRef: dailyId });

    const resumed = await migrateLocalToRemote({
      mode: "blank_remote",
      checkpointKey: "run_desktop_r24_custom_resume",
      checkpointStore,
      localClient: local,
      remoteClient: remote,
    });
    expect(resumed.reconciliation.verified).toBe(true);
    expect(remoteCustomObjects[0]?.data).toEqual({ dailyRef: canonicalDailyId });
    expect(remoteCustomObjects[0]?.summary).toBe(`Recap of [[${canonicalDailyId}]]`);
    const rewriteOps = captured.filter(
      (m) =>
        m.op.op === "object.upsert" &&
        m.op.entityType === customType &&
        m.op.entityId === customObjId &&
        JSON.stringify(m.op.payload).includes(canonicalDailyId),
    );
    expect(rewriteOps).toHaveLength(1);
  });
});
