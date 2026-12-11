import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ID_PREFIXES,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  asAttachmentId,
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asSpacePropertySchemaId,
  asTemplateId,
  asUserId,
  asWorkspaceId,
  isClientDeterministicId,
  sha256Hex,
  type AttachmentRecord,
  type DocumentHighlight,
  type DocumentRecord,
  type DocumentTemplate,
  type HighlightComment,
  type OutlineNode,
  type SavedView,
  type Space,
  type SpacePropertySchema,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPushRequest,
  type SyncPushResponse,
  type UserPreferences,
  type Workspace,
} from "@inkade/core";
import {
  LocalToRemoteMigrationError,
  checkDataDirCloudSync,
  createNodeMirrorFileSystem,
  createScheduledMarkdownMirror,
  getLocalSidecarStatus,
  migrateLocalToRemote,
  resolveTauriRuntimeBridge,
  runMarkdownEscapeMirror,
  startLocalSidecar,
  stopLocalSidecar,
  type MarkdownMirrorDocument,
  type MigrationClientLike,
  type MigrationProgressEvent,
  type MirrorFileSystem,
  type TauriRuntimeBridge,
} from "./bridge.ts";

interface SimulatedStore {
  workspace: Workspace;
  principalKey: string;
  principalKind: "user" | "token";
  userId: string | null;
  tokenId: string | null;
  spaces: Space[];
  spacePropertySchemas: SpacePropertySchema[];
  templates: DocumentTemplate[];
  documents: DocumentRecord[];
  outlineNodes: OutlineNode[];
  highlights: DocumentHighlight[];
  highlightComments: HighlightComment[];
  savedViews: SavedView[];
  preferences: UserPreferences | null;
  attachments: Array<{
    readonly meta: AttachmentRecord;
    readonly bytes: Uint8Array;
  }>;
  blobChunks: Map<string, Map<number, { totalChunks: number; bytes: Uint8Array }>>;
  completedBlobs: Map<string, string>;
  pushedOps: SyncMutationOp[];
  pushBatches: Array<readonly SyncMutationOp[]>;
  uploadedAttachmentIds: string[];
  oversizeDocIds?: Set<string> | undefined;
  pullPageSize?: number | undefined;
  failOnAttachmentIndex?: number | undefined;
  redirectDailyOnCreate?: boolean | undefined;
}

const NOW = "2026-12-07T02:00:00.000Z";
const TEST_TEMP_DIRS: string[] = [];

afterEach(() => {
  while (TEST_TEMP_DIRS.length > 0) {
    const dir = TEST_TEMP_DIRS.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createDefaultPrefs(): UserPreferences {
  return {
    uiTheme: "inkade",
    accentPreset: "ink",
    colorScheme: "system",
    iconPack: "auto",
    surfaceDensity: "comfortable",
    fontPreset: "editorial",
    codeFontPreset: "jetbrains",
    defaultSpaceId: null,
    dailyTemplateId: null,
    quickCaptureShortcut: "CommandOrControl+Shift+Space",
    reducedMotion: false,
    locale: "en-US",
  } as unknown as UserPreferences;
}

function createFakeSyncClient(store: SimulatedStore): MigrationClientLike {
  let uploadCalls = 0;

  return {
    auth: {
      whoami() {
        return Promise.resolve({
          workspaceId: store.workspace.id,
          principalKind: store.principalKind,
          tokenId: store.tokenId,
          userId: store.userId,
        });
      },
    },
    sync: {
      pull(input: SyncPullRequest) {
        const entries: SyncPullEntityRecord[] = [];
        let seq = 1;
        const pushPut = (entityType: SyncEntityType, entityId: string, data: unknown) => {
          if (entityType === "document" && store.oversizeDocIds?.has(entityId)) {
            const doc = data as DocumentRecord;
            entries.push({
              entityType: "document",
              entityId,
              op: "put",
              syncSeq: seq++,
              spaceId: doc.spaceId,
              documentId: doc.id,
              oversize: true,
              contentUrl: `/api/v1/sync/entities/document/${entityId}`,
              contentSha256: "sha_oversize",
              byteSize: new TextEncoder().encode(doc.contentMarkdown).byteLength,
            });
            return;
          }
          entries.push({
            entityType,
            entityId,
            op: "put",
            syncSeq: seq++,
            data,
          });
        };

        pushPut("workspace", store.workspace.id, store.workspace);
        for (const s of store.spaces) pushPut("space", s.id, s);
        for (const sc of store.spacePropertySchemas) pushPut("space_property_schema", sc.id, sc);
        for (const tpl of store.templates) pushPut("document_template", tpl.id, tpl);
        for (const doc of store.documents) pushPut("document", doc.id, doc);
        for (const node of store.outlineNodes) pushPut("outline_node", node.id, node);
        for (const hl of store.highlights) pushPut("document_highlight", hl.id, hl);
        for (const cmt of store.highlightComments) pushPut("highlight_comment", cmt.id, cmt);
        for (const view of store.savedViews) pushPut("saved_view", view.id, view);
        if (store.preferences) {
          pushPut("user_preferences", store.principalKey, {
            principalKey: store.principalKey,
            preferences: store.preferences,
            updatedAt: NOW,
          });
        }
        for (const att of store.attachments) {
          pushPut("attachment_meta", att.meta.id, att.meta);
        }

        const pageSize = store.pullPageSize ?? Math.max(1, entries.length);
        const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;
        const slice = entries.slice(offset, offset + pageSize);
        const nextOffset = offset + slice.length;
        const hasMore = nextOffset < entries.length;

        return Promise.resolve({
          protocolVersion: 1,
          serverInstanceId: "srv_test",
          syncEpoch: "ep_test",
          serverCurrentSeq: seq,
          scopeHash: "scope_test",
          entries: slice,
          hasMore,
          nextCursor: hasMore ? String(nextOffset) : null,
          appliedSeq: seq,
        });
      },

      getOversizeEntity(entityType, entityId) {
        if (entityType === "document") {
          const doc = store.documents.find((d) => d.id === entityId);
          if (doc) {
            return Promise.resolve({
              entityType,
              entityId,
              contentSha256: sha256Hex(doc.contentMarkdown),
              data: doc,
            });
          }
        }
        return Promise.reject(new Error(`Oversize entity not found: ${entityType}:${entityId}`));
      },

      uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes) {
        let chunks = store.blobChunks.get(sha256);
        if (!chunks) {
          chunks = new Map();
          store.blobChunks.set(sha256, chunks);
        }
        chunks.set(chunkIndex, { totalChunks, bytes: new Uint8Array(bytes) });
        const complete = chunks.size === totalChunks;
        if (complete) {
          const ordered: Uint8Array[] = [];
          let totalLength = 0;
          for (let i = 0; i < totalChunks; i += 1) {
            const part = chunks.get(i);
            if (!part) return Promise.reject(new Error(`Missing chunk ${i}`));
            ordered.push(part.bytes);
            totalLength += part.bytes.byteLength;
          }
          const combined = new Uint8Array(totalLength);
          let cursor = 0;
          for (const part of ordered) {
            combined.set(part, cursor);
            cursor += part.byteLength;
          }
          store.completedBlobs.set(sha256, new TextDecoder().decode(combined));
        }
        return Promise.resolve({
          sha256,
          chunkIndex,
          totalChunks,
          receivedChunks: chunks.size,
          byteSize: bytes.byteLength,
          complete,
        });
      },

      push(input: SyncPushRequest): Promise<SyncPushResponse> {
        const batchOps: SyncMutationOp[] = [];
        const results = input.mutations.map((env) => {
          const op = env.op;
          batchOps.push(op);
          store.pushedOps.push(op);

          if (op.kind === "space.upsert") {
            const spaceName = op.input.name ?? "Untitled Space";
            store.spaces.push({
              id: op.entityId,
              workspaceId: store.workspace.id,
              parentId: op.input.parentId ?? null,
              slug: op.input.slug ?? spaceName.toLowerCase(),
              name: spaceName,
              sortOrder: op.input.sortOrder ?? 0,
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
          } else if (op.kind === "document.create") {
            if (store.redirectDailyOnCreate && op.dailyDate) {
              const existingDaily = store.documents.find((d) => d.dailyDate === op.dailyDate);
              if (existingDaily && existingDaily.id !== op.entityId) {
                return {
                  mutationId: env.mutationId,
                  status: "redirected" as const,
                  entityType: "document" as const,
                  entityId: op.entityId,
                  canonicalEntityId: existingDaily.id,
                  canonicalDocumentId: existingDaily.id,
                };
              }
            }
            const markdown = op.contentBlobSha256
              ? (store.completedBlobs.get(op.contentBlobSha256) ?? "")
              : (op.input.contentMarkdown ?? "");
            store.documents.push({
              id: op.entityId,
              workspaceId: store.workspace.id,
              spaceId: op.input.spaceId,
              kind: op.input.kind,
              visibility: op.singletonKind === "tasks_inbox" ? "tasks_inbox" : "user",
              title: op.input.title ?? "",
              slug: op.input.slug ?? "doc",
              dailyDate: op.dailyDate ?? op.input.dailyDate ?? null,
              excerpt: markdown.slice(0, 60),
              tags: op.input.tags ?? [],
              contentMarkdown: markdown,
              contentText: markdown,
              version: 1,
              pinned: op.input.pinned ?? false,
              unreadAgentUpdate: false,
              lastEditedByType: "human",
              trashedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
          }

          return {
            mutationId: env.mutationId,
            status: "applied" as const,
          };
        });
        store.pushBatches.push(batchOps);
        return Promise.resolve({
          protocolVersion: 1,
          syncEpoch: "ep_remote",
          serverCurrentSeq: store.pushedOps.length,
          results,
        });
      },
    },
    attachments: {
      download(attachmentId) {
        const found = store.attachments.find((item) => item.meta.id === attachmentId);
        if (!found) {
          return Promise.reject(new Error(`Attachment not found on source: ${attachmentId}`));
        }
        return Promise.resolve(found.bytes);
      },
      upload(uploadInput) {
        uploadCalls += 1;
        if (store.failOnAttachmentIndex !== undefined && uploadCalls === store.failOnAttachmentIndex) {
          return Promise.reject(new Error(`Simulated upload failure at attachment #${uploadCalls}`));
        }
        const id = uploadInput.id ?? asAttachmentId(`att_uploaded_${uploadCalls}`);
        store.uploadedAttachmentIds.push(id);
        const bytes =
          uploadInput.data instanceof Uint8Array ? uploadInput.data : new Uint8Array(uploadInput.data);
        const meta: AttachmentRecord = {
          id,
          workspaceId: store.workspace.id,
          documentId: uploadInput.documentId ?? null,
          filename: uploadInput.filename,
          mimeType: uploadInput.mimeType ?? "application/octet-stream",
          byteSize: bytes.byteLength,
          sha256: uploadInput.sha256 ?? "sha_empty",
          storageKey: `key/${id}`,
          extractedText: uploadInput.extractedText ?? null,
          createdAt: NOW,
        };
        store.attachments.push({ meta, bytes });
        return Promise.resolve({
          attachment: meta,
          downloadUrl: `/api/v1/attachments/${id}/download`,
        });
      },
    },
  };
}

function createMemoryMirrorFs(): MirrorFileSystem & {
  readonly files: Map<string, string>;
  readonly writeCounts: Map<string, number>;
  readonly unlinks: string[];
} {
  const files = new Map<string, string>();
  const writeCounts = new Map<string, number>();
  const unlinks: string[] = [];

  return {
    files,
    writeCounts,
    unlinks,
    async mkdir() {},
    readFile(filePath) {
      return Promise.resolve(files.get(filePath) ?? null);
    },
    writeFile(filePath, content) {
      files.set(filePath, content);
      writeCounts.set(filePath, (writeCounts.get(filePath) ?? 0) + 1);
      return Promise.resolve();
    },
    unlink(filePath) {
      unlinks.push(filePath);
      files.delete(filePath);
      return Promise.resolve();
    },
  };
}

describe("Wave 4D Desktop Sidecar Bridge, Mode C Migration & Markdown Mirror", () => {
  it("invokes typed Tauri sidecar IPC commands and guards missing runtime", async () => {
    const calls: Array<{ command: string; args?: Record<string, unknown> | undefined }> = [];
    const bridge: TauriRuntimeBridge = {
      invoke<T = unknown>(command: string, args?: Record<string, unknown>) {
        calls.push({ command, args });
        if (command === "check_data_dir_cloud_sync") {
          return Promise.resolve({
            isCloudSynced: true,
            provider: "iCloud Drive",
            resolvedPath: "/Users/test/Library/Mobile Documents/com~apple~CloudDocs/inkade",
          } as T);
        }
        return Promise.resolve({
          running: command !== "stop_local_sidecar",
          url: command === "stop_local_sidecar" ? null : "http://127.0.0.1:4319",
          port: command === "stop_local_sidecar" ? null : 4319,
          pid: command === "stop_local_sidecar" ? null : 9912,
          secret: null,
          dataDir: "/Users/test/.inkade-data",
          serverInstanceId: "srv_local_1",
          cloudSyncWarning: null,
        } as T);
      },
    };

    expect(resolveTauriRuntimeBridge(bridge)).toBe(bridge);
    const status = await getLocalSidecarStatus(bridge);
    expect(status.running).toBe(true);
    expect(status.port).toBe(4319);

    const started = await startLocalSidecar(
      { dataDir: "/Users/test/.inkade-data", preferredPort: 4319, allowCloudSync: false },
      bridge,
    );
    expect(started.url).toBe("http://127.0.0.1:4319");

    const cloud = await checkDataDirCloudSync("~/Library/Mobile Documents/inkade", bridge);
    expect(cloud.isCloudSynced).toBe(true);
    expect(cloud.provider).toBe("iCloud Drive");

    const stopped = await stopLocalSidecar(bridge);
    expect(stopped.running).toBe(false);

    expect(calls.map((c) => c.command)).toEqual([
      "get_sidecar_status",
      "start_local_sidecar",
      "check_data_dir_cloud_sync",
      "stop_local_sidecar",
    ]);
    expect(calls[1]?.args).toEqual({
      dataDir: "/Users/test/.inkade-data",
      preferredPort: 4319,
      allowCloudSync: false,
    });

    const offline = await getLocalSidecarStatus(null);
    expect(offline.running).toBe(false);
    let missingRuntimeError: unknown = null;
    try {
      await startLocalSidecar({}, null);
    } catch (error) {
      missingRuntimeError = error;
    }
    expect(String(missingRuntimeError)).toMatch(/unavailable/i);
  });

  it("Mode C blank_remote migrates paginated entities in causal order, chunks >400KB blobs, and rejects non-empty remote", async () => {
    const oversizeContent = "A".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 24_000);
    const attBytes1 = new Uint8Array([1, 2, 3, 4]);
    const attSha1 = sha256Hex(attBytes1);

    const localStore: SimulatedStore = {
      workspace: {
        id: asWorkspaceId("ws_local"),
        slug: "local",
        name: "Local Standalone",
        ownerUserId: asUserId("usr_local"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      principalKey: "user:usr_local",
      principalKind: "user",
      userId: "usr_local",
      tokenId: null,
      spaces: [
        {
          id: asSpaceId("spc_child_01abcdefghijklmnopqr"),
          workspaceId: asWorkspaceId("ws_local"),
          parentId: asSpaceId("spc_parent_01abcdefghijklmnop"),
          slug: "subproject",
          name: "Subproject",
          sortOrder: 2,
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: asSpaceId("spc_parent_01abcdefghijklmnop"),
          workspaceId: asWorkspaceId("ws_local"),
          parentId: null,
          slug: "research",
          name: "Research",
          sortOrder: 1,
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      spacePropertySchemas: [
        {
          id: asSpacePropertySchemaId("sps_01abcdefghijklmnopqrst"),
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: asSpaceId("spc_parent_01abcdefghijklmnop"),
          templateId: null,
          fields: [],
          updatedAt: NOW,
        },
      ],
      templates: [
        {
          id: asTemplateId("tpl_01abcdefghijklmnopqrst"),
          workspaceId: asWorkspaceId("ws_local"),
          name: "Spec Template",
          kind: "article",
          description: "",
          contentMarkdown: "# Template",
          isDefaultDaily: false,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      documents: [
        {
          id: asDocumentId("doc_big_01abcdefghijklmnopq"),
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: asSpaceId("spc_child_01abcdefghijklmnopqr"),
          kind: "article",
          visibility: "user",
          title: "Large Doc",
          slug: "large-doc",
          dailyDate: null,
          excerpt: "AAA",
          tags: ["spec"],
          contentMarkdown: oversizeContent,
          contentText: oversizeContent,
          version: 2,
          pinned: true,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: asDocumentId("doc_outline_01abcdefghijklm"),
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: asSpaceId("spc_parent_01abcdefghijklmnop"),
          kind: "outline",
          visibility: "user",
          title: "Outline Doc",
          slug: "outline-doc",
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
        },
      ],
      outlineNodes: [
        {
          id: asOutlineNodeId("nod_child_01abcdefghijklmn"),
          documentId: asDocumentId("doc_outline_01abcdefghijklm"),
          parentNodeId: asOutlineNodeId("nod_root_01abcdefghijklmno"),
          orderKey: "a1",
          contentMarkdown: "Child bullet",
          contentText: "Child bullet",
          checked: false,
          collapsed: false,
          authorType: "human",
          authorId: asUserId("usr_local"),
          sourceBindingId: null,
          mirrorOfNodeId: null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
        {
          id: asOutlineNodeId("nod_root_01abcdefghijklmno"),
          documentId: asDocumentId("doc_outline_01abcdefghijklm"),
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Parent bullet",
          contentText: "Parent bullet",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: asUserId("usr_local"),
          sourceBindingId: null,
          mirrorOfNodeId: null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
      ],
      highlights: [
        {
          id: asHighlightId("hl_01abcdefghijklmnopqrstu"),
          workspaceId: asWorkspaceId("ws_local"),
          documentId: asDocumentId("doc_big_01abcdefghijklmnopq"),
          anchorKind: "quote" as const,
          quote: "AAAA",
          prefixContext: "",
          suffixContext: "",
          color: "amber",
          noteMarkdown: "Note",
          bindingId: null,
          status: "open",
          resolvedAt: null,
          resolvedByType: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      highlightComments: [
        {
          id: asHighlightCommentId("cmt_01abcdefghijklmnopqrst"),
          workspaceId: asWorkspaceId("ws_local"),
          highlightId: asHighlightId("hl_01abcdefghijklmnopqrstu"),
          documentId: asDocumentId("doc_big_01abcdefghijklmnopq"),
          authorType: "human",
          authorId: asUserId("usr_local"),
          authorName: "Tester",
          bodyMarkdown: "Looks great",
          sentToAgentAt: null,
          wakeEventId: null,
          createdAt: NOW,
          updatedAt: NOW,
        } as unknown as HighlightComment,
      ],
      savedViews: [
        {
          id: asSavedViewId("view_01abcdefghijklmnopqrs"),
          workspaceId: asWorkspaceId("ws_local"),
          name: "Research View",
          filter: { spaceId: asSpaceId("spc_parent_01abcdefghijklmnop") },
          displayMode: "grid",
          groupByField: null,
          visibleColumns: null,
          columnWidths: null,
          sortRules: null,
          sortOrder: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      preferences: createDefaultPrefs(),
      attachments: [
        {
          meta: {
            id: asAttachmentId("att_01abcdefghijklmnopqrst"),
            workspaceId: asWorkspaceId("ws_local"),
            documentId: asDocumentId("doc_big_01abcdefghijklmnopq"),
            filename: "diagram.png",
            mimeType: "image/png",
            byteSize: attBytes1.byteLength,
            sha256: attSha1,
            storageKey: "local/att1",
            extractedText: null,
            createdAt: NOW,
          },
          bytes: attBytes1,
        },
      ],
      blobChunks: new Map(),
      completedBlobs: new Map(),
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
      oversizeDocIds: new Set(["doc_big_01abcdefghijklmnopq"]),
      pullPageSize: 2,
    };

    const nonEmptyRemoteStore: SimulatedStore = {
      workspace: {
        id: asWorkspaceId("ws_remote"),
        slug: "remote",
        name: "Remote",
        ownerUserId: asUserId("usr_remote"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      principalKey: "user:usr_remote",
      principalKind: "user",
      userId: "usr_remote",
      tokenId: null,
      spaces: [],
      spacePropertySchemas: [],
      templates: [],
      documents: [
        {
          id: asDocumentId("doc_existing_remote_userdoc1"),
          workspaceId: asWorkspaceId("ws_remote"),
          spaceId: asSpaceId("spc_existing_01abcdefghijkl"),
          kind: "article",
          visibility: "user",
          title: "Existing Doc",
          slug: "existing-doc",
          dailyDate: null,
          excerpt: "",
          tags: [],
          contentMarkdown: "hi",
          contentText: "hi",
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      outlineNodes: [],
      highlights: [],
      highlightComments: [],
      savedViews: [],
      preferences: null,
      attachments: [],
      blobChunks: new Map(),
      completedBlobs: new Map(),
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
    };

    const localClient = createFakeSyncClient(localStore);
    let nonEmptyRemoteError: unknown = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        localClient,
        remoteClient: createFakeSyncClient(nonEmptyRemoteStore),
      });
    } catch (error) {
      nonEmptyRemoteError = error;
    }
    expect(String(nonEmptyRemoteError)).toMatch(/merge_existing/);

    const blankRemoteStore: SimulatedStore = {
      ...nonEmptyRemoteStore,
      documents: [],
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
      completedBlobs: new Map(),
      blobChunks: new Map(),
    };
    const progressEvents: MigrationProgressEvent[] = [];
    const result = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient,
      remoteClient: createFakeSyncClient(blankRemoteStore),
      onProgress: (ev) => progressEvents.push(ev),
    });

    expect(result.mode).toBe("blank_remote");
    expect(result.targetWorkspaceId).toBe(asWorkspaceId("ws_remote"));
    expect(result.remappedIdsCount).toBe(0);
    expect(result.uploadedAttachments).toBe(1);
    expect(result.skippedAttachments).toBe(0);
    expect(progressEvents.at(-1)?.phase).toBe("complete");

    const opKinds = blankRemoteStore.pushedOps.map((op) => op.kind);
    expect(opKinds).toEqual([
      "space.upsert",
      "space.upsert",
      "space_property_schema.upsert",
      "document_template.upsert",
      "document.create",
      "document.create",
      "outline.batch",
      "highlight.create",
      "highlight_comment.create",
      "saved_view.upsert",
      "preferences.patch",
    ]);

    // Parent space precedes child space, parent outline node precedes child node
    const firstSpace = blankRemoteStore.pushedOps[0];
    const secondSpace = blankRemoteStore.pushedOps[1];
    expect(firstSpace?.kind === "space.upsert" && firstSpace.entityId).toBe(
      asSpaceId("spc_parent_01abcdefghijklmnop"),
    );
    expect(secondSpace?.kind === "space.upsert" && secondSpace.entityId).toBe(
      asSpaceId("spc_child_01abcdefghijklmnopqr"),
    );

    const outlinePush = blankRemoteStore.pushedOps.find((op) => op.kind === "outline.batch");
    expect(outlinePush?.kind === "outline.batch").toBe(true);
    if (outlinePush?.kind === "outline.batch") {
      expect(outlinePush.operations.map((o) => (o.op === "create" ? o.id : ""))).toEqual([
        asOutlineNodeId("nod_root_01abcdefghijklmno"),
        asOutlineNodeId("nod_child_01abcdefghijklmn"),
      ]);
    }

    // Oversize doc uploaded in <= 384KB blob chunks and reassembled cleanly
    const expectedBlobSha = sha256Hex(new TextEncoder().encode(oversizeContent));
    expect(blankRemoteStore.completedBlobs.get(expectedBlobSha)).toBe(oversizeContent);
    expect(blankRemoteStore.blobChunks.get(expectedBlobSha)?.size).toBe(
      Math.ceil(new TextEncoder().encode(oversizeContent).byteLength / SYNC_BLOB_CHUNK_MAX_BYTES),
    );
    const largeDocPush = blankRemoteStore.pushedOps.find(
      (op) => op.kind === "document.create" && op.entityId === asDocumentId("doc_big_01abcdefghijklmnopq"),
    );
    expect(largeDocPush?.kind === "document.create" && largeDocPush.contentBlobSha256).toBe(
      expectedBlobSha,
    );

    // Preferences mapped to remote principal actor key
    const prefPush = blankRemoteStore.pushedOps.find((op) => op.kind === "preferences.patch");
    expect(prefPush?.kind === "preferences.patch" && prefPush.entityId).toBe("user:usr_remote");
  });

  it("resumes interrupted attachment migration from checkpoint without duplicating completed attachments", async () => {
    const b1 = new Uint8Array([10, 20]);
    const b2 = new Uint8Array([30, 40]);
    const localStore: SimulatedStore = {
      workspace: {
        id: asWorkspaceId("ws_local"),
        slug: "local",
        name: "Local",
        ownerUserId: asUserId("usr_local"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      principalKey: "user:usr_local",
      principalKind: "user",
      userId: "usr_local",
      tokenId: null,
      spaces: [
        {
          id: asSpaceId("spc_local_01abcdefghijklmno"),
          workspaceId: asWorkspaceId("ws_local"),
          parentId: null,
          slug: "notes",
          name: "Notes",
          sortOrder: 0,
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      spacePropertySchemas: [],
      templates: [],
      documents: [
        {
          id: asDocumentId("doc_local_01abcdefghijklmno"),
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: asSpaceId("spc_local_01abcdefghijklmno"),
          kind: "article",
          visibility: "user",
          title: "With Files",
          slug: "with-files",
          dailyDate: null,
          excerpt: "",
          tags: [],
          contentMarkdown: "![a](/api/v1/attachments/att_1111111111111111/download)",
          contentText: "a",
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      outlineNodes: [],
      highlights: [],
      highlightComments: [],
      savedViews: [],
      preferences: null,
      attachments: [
        {
          meta: {
            id: asAttachmentId("att_1111111111111111"),
            workspaceId: asWorkspaceId("ws_local"),
            documentId: asDocumentId("doc_local_01abcdefghijklmno"),
            filename: "first.png",
            mimeType: "image/png",
            byteSize: b1.byteLength,
            sha256: sha256Hex(b1),
            storageKey: "k1",
            extractedText: null,
            createdAt: NOW,
          },
          bytes: b1,
        },
        {
          meta: {
            id: asAttachmentId("att_2222222222222222"),
            workspaceId: asWorkspaceId("ws_local"),
            documentId: asDocumentId("doc_local_01abcdefghijklmno"),
            filename: "second.png",
            mimeType: "image/png",
            byteSize: b2.byteLength,
            sha256: sha256Hex(b2),
            storageKey: "k2",
            extractedText: null,
            createdAt: NOW,
          },
          bytes: b2,
        },
      ],
      blobChunks: new Map(),
      completedBlobs: new Map(),
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
    };

    const remoteStore: SimulatedStore = {
      workspace: {
        id: asWorkspaceId("ws_remote"),
        slug: "remote",
        name: "Remote",
        ownerUserId: asUserId("usr_remote"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      principalKey: "user:usr_remote",
      principalKind: "user",
      userId: "usr_remote",
      tokenId: null,
      spaces: [],
      spacePropertySchemas: [],
      templates: [],
      documents: [],
      outlineNodes: [],
      highlights: [],
      highlightComments: [],
      savedViews: [],
      preferences: null,
      attachments: [],
      blobChunks: new Map(),
      completedBlobs: new Map(),
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
      failOnAttachmentIndex: 2,
    };

    let caught: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "blank_remote",
        localClient: createFakeSyncClient(localStore),
        remoteClient: createFakeSyncClient(remoteStore),
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) {
        caught = error;
      }
    }

    expect(caught).not.toBeNull();
    expect(caught?.checkpoint.completedAttachmentIds).toEqual(["att_1111111111111111"]);
    expect(remoteStore.uploadedAttachmentIds).toEqual(["att_1111111111111111"]);

    remoteStore.failOnAttachmentIndex = undefined;
    const resumed = await migrateLocalToRemote({
      mode: "blank_remote",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(remoteStore),
      checkpoint: caught?.checkpoint,
    });

    expect(resumed.skippedAttachments).toBe(1);
    expect(resumed.uploadedAttachments).toBe(1);
    expect(remoteStore.uploadedAttachmentIds).toEqual([
      "att_1111111111111111",
      "att_2222222222222222",
    ]);
  });

  it("Mode C merge_existing remaps colliding IDs, rewrites all cross-references and attachment links, and merges Daily singletons", async () => {
    const attBytes = new Uint8Array([7, 8, 9]);
    const attSha = sha256Hex(attBytes);

    const collidingSpaceId = asSpaceId("spc_collide_01abcdefghijklm");
    const collidingDocId = asDocumentId("doc_collide_01abcdefghijklm");
    const localDailyId = asDocumentId("doc_local_daily_01abcdefghi");
    const remoteDailyId = asDocumentId("doc_remote_daily_01abcdefgh");
    const collidingNodeId = asOutlineNodeId("nod_collide_01abcdefghijklm");
    const collidingHlId = asHighlightId("hl_collide_01abcdefghijklmn");
    const collidingCommentId = asHighlightCommentId("cmt_collide_01abcdefghijklm");
    const collidingTemplateId = asTemplateId("tpl_collide_01abcdefghijklm");
    const collidingViewId = asSavedViewId("view_collide_01abcdefghijkl");
    const collidingSchemaId = asSpacePropertySchemaId("sps_collide_01abcdefghijklm");
    const collidingAttId = asAttachmentId("att_collide_01abcdefghijklm");

    const localStore: SimulatedStore = {
      workspace: {
        id: asWorkspaceId("ws_local"),
        slug: "local",
        name: "Local",
        ownerUserId: asUserId("usr_local"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      principalKey: "user:usr_local",
      principalKind: "user",
      userId: "usr_local",
      tokenId: null,
      spaces: [
        {
          id: collidingSpaceId,
          workspaceId: asWorkspaceId("ws_local"),
          parentId: null,
          slug: "general",
          name: "General",
          sortOrder: 0,
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: asSpaceId("spc_child_unique_01abcdefgh"),
          workspaceId: asWorkspaceId("ws_local"),
          parentId: collidingSpaceId,
          slug: "child-space",
          name: "Child Space",
          sortOrder: 1,
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      spacePropertySchemas: [
        {
          id: collidingSchemaId,
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: collidingSpaceId,
          templateId: collidingTemplateId,
          fields: [],
          updatedAt: NOW,
        },
      ],
      templates: [
        {
          id: collidingTemplateId,
          workspaceId: asWorkspaceId("ws_local"),
          name: "Meeting Note",
          kind: "article",
          description: "",
          contentMarkdown: "Img ![m](/api/v1/attachments/att_collide_01abcdefghijklm/download)",
          isDefaultDaily: false,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      documents: [
        {
          id: collidingDocId,
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: collidingSpaceId,
          kind: "article",
          visibility: "user",
          title: "Spec With Attachment",
          slug: "spec-with-attachment",
          dailyDate: null,
          excerpt: "spec",
          tags: [],
          contentMarkdown: "See ![img](/api/v1/attachments/att_collide_01abcdefghijklm/download)",
          contentText: "See",
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: localDailyId,
          workspaceId: asWorkspaceId("ws_local"),
          spaceId: collidingSpaceId,
          kind: "outline",
          visibility: "user",
          title: "2026-12-07",
          slug: "2026-12-07",
          dailyDate: "2026-12-07",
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
        },
      ],
      outlineNodes: [
        {
          id: collidingNodeId,
          documentId: localDailyId,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Daily task",
          contentText: "Daily task",
          checked: false,
          collapsed: false,
          authorType: "human",
          authorId: asUserId("usr_local"),
          sourceBindingId: null,
          mirrorOfNodeId: null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
        {
          id: asOutlineNodeId("nod_mirror_unique_01abcdefg"),
          documentId: collidingDocId,
          parentNodeId: collidingNodeId,
          orderKey: "a1",
          contentMarkdown: "Mirrored ![x](/api/v1/attachments/att_collide_01abcdefghijklm/download)",
          contentText: "Mirrored",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: asUserId("usr_local"),
          sourceBindingId: null,
          mirrorOfNodeId: collidingNodeId,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
      ],
      highlights: [
        {
          id: collidingHlId,
          workspaceId: asWorkspaceId("ws_local"),
          documentId: collidingDocId,
          anchorKind: "quote" as const,
          quote: "See",
          prefixContext: "",
          suffixContext: "",
          color: "amber",
          noteMarkdown: "Link /api/v1/attachments/att_collide_01abcdefghijklm/download",
          bindingId: null,
          status: "open",
          resolvedAt: null,
          resolvedByType: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      highlightComments: [
        {
          id: collidingCommentId,
          workspaceId: asWorkspaceId("ws_local"),
          highlightId: collidingHlId,
          documentId: collidingDocId,
          authorType: "human",
          authorId: asUserId("usr_local"),
          authorName: "Tester",
          bodyMarkdown: "Ref /api/v1/attachments/att_collide_01abcdefghijklm/download",
          sentToAgentAt: null,
          wakeEventId: null,
          createdAt: NOW,
          updatedAt: NOW,
        } as unknown as HighlightComment,
      ],
      savedViews: [
        {
          id: collidingViewId,
          workspaceId: asWorkspaceId("ws_local"),
          name: "Saved",
          filter: {
            spaceId: collidingSpaceId,
            taskFilter: { spaceId: collidingSpaceId },
          },
          displayMode: "table",
          groupByField: null,
          visibleColumns: null,
          columnWidths: null,
          sortRules: null,
          sortOrder: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      preferences: null,
      attachments: [
        {
          meta: {
            id: collidingAttId,
            workspaceId: asWorkspaceId("ws_local"),
            documentId: collidingDocId,
            filename: "collide.png",
            mimeType: "image/png",
            byteSize: attBytes.byteLength,
            sha256: attSha,
            storageKey: "k_col",
            extractedText: null,
            createdAt: NOW,
          },
          bytes: attBytes,
        },
      ],
      blobChunks: new Map(),
      completedBlobs: new Map(),
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
    };

    const remoteStore: SimulatedStore = {
      workspace: {
        id: asWorkspaceId("ws_remote"),
        slug: "remote",
        name: "Remote",
        ownerUserId: asUserId("usr_remote"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      principalKey: "user:usr_remote",
      principalKind: "user",
      userId: "usr_remote",
      tokenId: null,
      spaces: [
        {
          id: collidingSpaceId,
          workspaceId: asWorkspaceId("ws_remote"),
          parentId: null,
          slug: "general",
          name: "Existing General",
          sortOrder: 0,
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      spacePropertySchemas: [
        {
          id: collidingSchemaId,
          workspaceId: asWorkspaceId("ws_remote"),
          spaceId: collidingSpaceId,
          templateId: null,
          fields: [],
          updatedAt: NOW,
        },
      ],
      templates: [
        {
          id: collidingTemplateId,
          workspaceId: asWorkspaceId("ws_remote"),
          name: "Remote Tpl",
          kind: "article",
          description: "",
          contentMarkdown: "",
          isDefaultDaily: false,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      documents: [
        {
          id: collidingDocId,
          workspaceId: asWorkspaceId("ws_remote"),
          spaceId: collidingSpaceId,
          kind: "article",
          visibility: "user",
          title: "Remote Existing Doc",
          slug: "remote-existing-doc",
          dailyDate: null,
          excerpt: "",
          tags: [],
          contentMarkdown: "remote",
          contentText: "remote",
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: remoteDailyId,
          workspaceId: asWorkspaceId("ws_remote"),
          spaceId: collidingSpaceId,
          kind: "outline",
          visibility: "user",
          title: "2026-12-07",
          slug: "2026-12-07",
          dailyDate: "2026-12-07",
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
        },
      ],
      outlineNodes: [
        {
          id: collidingNodeId,
          documentId: remoteDailyId,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Existing remote bullet",
          contentText: "Existing remote bullet",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: asUserId("usr_remote"),
          sourceBindingId: null,
          mirrorOfNodeId: null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        },
      ],
      highlights: [
        {
          id: collidingHlId,
          workspaceId: asWorkspaceId("ws_remote"),
          documentId: collidingDocId,
          anchorKind: "quote" as const,
          quote: "remote",
          prefixContext: "",
          suffixContext: "",
          color: "amber",
          noteMarkdown: "",
          bindingId: null,
          status: "open",
          resolvedAt: null,
          resolvedByType: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      highlightComments: [
        {
          id: collidingCommentId,
          workspaceId: asWorkspaceId("ws_remote"),
          highlightId: collidingHlId,
          documentId: collidingDocId,
          authorType: "human",
          authorId: asUserId("usr_remote"),
          authorName: "R",
          bodyMarkdown: "c",
          sentToAgentAt: null,
          wakeEventId: null,
          createdAt: NOW,
          updatedAt: NOW,
        } as unknown as HighlightComment,
      ],
      savedViews: [
        {
          id: collidingViewId,
          workspaceId: asWorkspaceId("ws_remote"),
          name: "Remote View",
          filter: {},
          displayMode: "grid",
          groupByField: null,
          visibleColumns: null,
          columnWidths: null,
          sortRules: null,
          sortOrder: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      preferences: null,
      attachments: [
        {
          meta: {
            id: collidingAttId,
            workspaceId: asWorkspaceId("ws_remote"),
            documentId: collidingDocId,
            filename: "existing.png",
            mimeType: "image/png",
            byteSize: 1,
            sha256: "existing_sha",
            storageKey: "remote/existing",
            extractedText: null,
            createdAt: NOW,
          },
          bytes: new Uint8Array([1]),
        },
      ],
      blobChunks: new Map(),
      completedBlobs: new Map(),
      pushedOps: [],
      pushBatches: [],
      uploadedAttachmentIds: [],
    };

    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: createFakeSyncClient(localStore),
      remoteClient: createFakeSyncClient(remoteStore),
    });

    expect(result.mode).toBe("merge_existing");
    expect(result.targetWorkspaceId).toBe(asWorkspaceId("ws_remote"));
    expect(result.remappedIdsCount).toBe(10);
    expect(result.warnings.length).toBeGreaterThanOrEqual(1);

    const newSpaceId = result.idMap.get(collidingSpaceId);
    const newDocId = result.idMap.get(collidingDocId);
    const newNodeId = result.idMap.get(collidingNodeId);
    const newHlId = result.idMap.get(collidingHlId);
    const newCommentId = result.idMap.get(collidingCommentId);
    const newTplId = result.idMap.get(collidingTemplateId);
    const newViewId = result.idMap.get(collidingViewId);
    const newAttId = result.idMap.get(collidingAttId);

    expect(isClientDeterministicId(ID_PREFIXES.space, newSpaceId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.document, newDocId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.outlineNode, newNodeId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.highlight, newHlId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.highlightComment, newCommentId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.template, newTplId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.savedView, newViewId)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.attachment, newAttId)).toBe(true);
    expect(result.idMap.get(localDailyId)).toBe(remoteDailyId);

    // Child space rewired parentId -> newSpaceId and colliding slug disambiguated
    const childSpacePush = remoteStore.pushedOps.find(
      (op) => op.kind === "space.upsert" && op.entityId === asSpaceId("spc_child_unique_01abcdefgh"),
    );
    expect(childSpacePush?.kind === "space.upsert" && childSpacePush.input.parentId).toBe(
      asSpaceId(newSpaceId ?? ""),
    );
    const remappedSpacePush = remoteStore.pushedOps.find(
      (op) => op.kind === "space.upsert" && op.entityId === asSpaceId(newSpaceId ?? ""),
    );
    expect(remappedSpacePush?.kind === "space.upsert" && remappedSpacePush.input.slug).toBe(
      "general-imported-1",
    );

    // Document rewired spaceId and inline attachment URL
    const docPush = remoteStore.pushedOps.find(
      (op) => op.kind === "document.create" && op.entityId === asDocumentId(newDocId ?? ""),
    );
    expect(docPush?.kind === "document.create" && docPush.input.spaceId).toBe(
      asSpaceId(newSpaceId ?? ""),
    );
    expect(docPush?.kind === "document.create" && docPush.input.contentMarkdown).toContain(
      `/api/v1/attachments/${newAttId}/download`,
    );

    // Daily outline node pushed onto canonical remoteDailyId with remapped nodeId
    const dailyOutlinePush = remoteStore.pushedOps.find(
      (op) => op.kind === "outline.batch" && op.entityId === remoteDailyId,
    );
    expect(dailyOutlinePush?.kind === "outline.batch").toBe(true);
    if (dailyOutlinePush?.kind === "outline.batch") {
      const firstOp = dailyOutlinePush.operations[0];
      expect(firstOp?.op === "create" && firstOp.id).toBe(asOutlineNodeId(newNodeId ?? ""));
    }

    // Mirror node rewired parentNodeId & mirrorOfNodeId & markdown URL
    const mirrorOutlinePush = remoteStore.pushedOps.find(
      (op) => op.kind === "outline.batch" && op.entityId === asDocumentId(newDocId ?? ""),
    );
    if (mirrorOutlinePush?.kind === "outline.batch") {
      const op = mirrorOutlinePush.operations[0];
      expect(op?.op === "create" && op.parentNodeId).toBe(asOutlineNodeId(newNodeId ?? ""));
      expect(op?.op === "create" && op.mirrorOfNodeId).toBe(asOutlineNodeId(newNodeId ?? ""));
      expect(op?.op === "create" && op.contentMarkdown).toContain(
        `/api/v1/attachments/${newAttId}/download`,
      );
    }

    // Highlight, comment, savedView, and uploaded attachment all follow remapped IDs
    const hlPush = remoteStore.pushedOps.find((op) => op.kind === "highlight.create");
    expect(hlPush?.kind === "highlight.create" && hlPush.documentId).toBe(asDocumentId(newDocId ?? ""));
    const cmtPush = remoteStore.pushedOps.find((op) => op.kind === "highlight_comment.create");
    expect(cmtPush?.kind === "highlight_comment.create" && cmtPush.highlightId).toBe(
      asHighlightId(newHlId ?? ""),
    );
    const viewPush = remoteStore.pushedOps.find((op) => op.kind === "saved_view.upsert");
    expect(viewPush?.kind === "saved_view.upsert" && viewPush.input.filter?.spaceId).toBe(
      asSpaceId(newSpaceId ?? ""),
    );

    const uploadedAtt = remoteStore.attachments.find((a) => a.meta.id === newAttId);
    expect(uploadedAtt?.meta.documentId).toBe(asDocumentId(newDocId ?? ""));
    expect(uploadedAtt?.meta.sha256).toBe(attSha);
  });

  it("Markdown escape mirror exports frontmatter + outline bullets incrementally, removes deleted docs, and supports Node FS + scheduler", async () => {
    const fs = createMemoryMirrorFs();
    const spaces = [{ id: "spc_1", slug: "notes", name: "Notes" }];
    let currentDocs: MarkdownMirrorDocument[] = [
      {
        id: "doc_art_12345678",
        title: "Architecture Spec",
        kind: "article" as const,
        spaceId: "spc_1",
        tags: ["arch"],
        contentMarkdown: "# Heading\nBody text",
        updatedAt: "2026-12-07T01:00:00.000Z",
        version: 2,
      },
      {
        id: "doc_out_abcdefgh",
        title: "Daily Checklist",
        kind: "outline" as const,
        spaceId: "spc_1",
        tags: ["tasks"],
        outlineNodes: [
          {
            id: asOutlineNodeId("nod_1"),
            documentId: asDocumentId("doc_out_abcdefgh"),
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Top item",
            contentText: "Top item",
            checked: false,
            collapsed: false,
            authorType: "human" as const,
            authorId: null,
            sourceBindingId: null,
            mirrorOfNodeId: null,
            createdAt: NOW,
            updatedAt: NOW,
            deletedAt: null,
          },
          {
            id: asOutlineNodeId("nod_2"),
            documentId: asDocumentId("doc_out_abcdefgh"),
            parentNodeId: asOutlineNodeId("nod_1"),
            orderKey: "a1",
            contentMarkdown: "Nested child",
            contentText: "Nested child",
            checked: true,
            collapsed: false,
            authorType: "human" as const,
            authorId: null,
            sourceBindingId: null,
            mirrorOfNodeId: null,
            createdAt: NOW,
            updatedAt: NOW,
            deletedAt: null,
          },
        ],
        updatedAt: "2026-12-07T01:00:00.000Z",
        version: 1,
      },
      {
        id: "doc_trashed_99999999",
        title: "Deleted",
        kind: "article" as const,
        spaceId: "spc_1",
        status: "trashed",
        contentMarkdown: "Should not export",
        updatedAt: NOW,
        version: 1,
      },
    ];

    const run1 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(currentDocs),
      spaces,
      fs,
      targetDir: "/mirror-root",
      nowIso: () => "2026-12-07T02:00:00.000Z",
    });

    expect(run1.documentCount).toBe(2);
    expect(run1.writtenFiles.length).toBe(2);
    expect(fs.files.get("/mirror-root/_inkade-mirror-manifest.json")).toContain("doc_art_12345678");
    const outlineMirror = fs.files.get("/mirror-root/notes/Daily-Checklist-abcdefgh.md") ?? "";
    expect(outlineMirror).toContain("id: doc_out_abcdefgh");
    expect(outlineMirror).toContain("kind: outline");
    expect(outlineMirror).toContain("space: notes");
    expect(outlineMirror).toContain("version: 1");
    expect(outlineMirror).toContain("- [ ] Top item");
    expect(outlineMirror).toContain("  - [x] Nested child");

    // 2nd run: article unchanged, outline removed -> 0 writes on unchanged article, unlink on deleted outline
    currentDocs = [currentDocs[0]!];
    const run2 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(currentDocs),
      spaces,
      fs,
      targetDir: "/mirror-root",
      nowIso: () => "2026-12-07T02:05:00.000Z",
    });
    expect(run2.skippedFiles).toEqual(["notes/Architecture-Spec-12345678.md"]);
    expect(run2.writtenFiles).toEqual([]);
    expect(run2.removedFiles).toEqual(["notes/Daily-Checklist-abcdefgh.md"]);
    expect(fs.writeCounts.get("/mirror-root/notes/Architecture-Spec-12345678.md")).toBe(1);

    // Real Node/Bun lazy FS helper writes & unlinks cleanly in isolated temp dir
    const tempMirrorDir = mkdtempSync(join(tmpdir(), "inkade-mirror-"));
    TEST_TEMP_DIRS.push(tempMirrorDir);
    const nodeFs = createNodeMirrorFileSystem();
    const realRun = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(currentDocs),
      spaces,
      fs: nodeFs,
      targetDir: tempMirrorDir,
    });
    expect(realRun.documentCount).toBe(1);
    expect(await nodeFs.readFile(join(tempMirrorDir, realRun.writtenFiles[0]!))).toContain("# Heading");

    // Tampered manifest path traversal entries must NEVER delete files outside targetDir
    const traversalParent = mkdtempSync(join(tmpdir(), "inkade-mirror-sec-"));
    TEST_TEMP_DIRS.push(traversalParent);
    const confinedMirrorDir = join(traversalParent, "mirror");
    const outsideVictimPath = join(traversalParent, "outside-victim.txt");
    await nodeFs.mkdir(confinedMirrorDir, { recursive: true });
    await nodeFs.writeFile(outsideVictimPath, "MUST-SURVIVE");
    await nodeFs.writeFile(
      join(confinedMirrorDir, "_inkade-mirror-manifest.json"),
      JSON.stringify({
        mirroredAt: "2026-12-07T00:00:00.000Z",
        documentCount: 4,
        sha256ByDocId: {},
        relativePathByDocId: {
          doc_escape_dotdot: "../outside-victim.txt",
          doc_escape_abs: outsideVictimPath,
          doc_escape_backslash: "..\\outside-victim.txt",
          doc_escape_manifest: "_inkade-mirror-manifest.json",
        },
      }),
    );
    const traversalRun = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([]),
      spaces: [],
      fs: nodeFs,
      targetDir: confinedMirrorDir,
    });
    expect(traversalRun.removedFiles).toEqual([]);
    expect(await nodeFs.readFile(outsideVictimPath)).toBe("MUST-SURVIVE");

    // Single-flight scheduler coalesces overlapping runs
    let runsStarted = 0;
    let releaseRun!: () => void;
    const scheduler = createScheduledMarkdownMirror({
      intervalMs: 10,
      runMirror: () => {
        runsStarted += 1;
        return new Promise<string>((resolve) => {
          releaseRun = () => resolve("ok");
        });
      },
    });
    const p1 = scheduler.runNow();
    const p2 = scheduler.runNow();
    expect(scheduler.isRunning()).toBe(true);
    expect(runsStarted).toBe(1);
    scheduler.start();
    expect(scheduler.isScheduled()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(runsStarted).toBe(1);
    releaseRun();
    expect(await p1).toBe("ok");
    expect(await p2).toBe("ok");
    scheduler.stop();
    expect(scheduler.isScheduled()).toBe(false);
  });
});
