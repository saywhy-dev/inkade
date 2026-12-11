import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  type DocumentHighlight,
  type DocumentRecord,
  type OutlineNode,
  type SavedView,
  type Space,
  type SyncEntityType,
  type SyncMutationOp,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPushRequest,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { migrateLocalToRemote } from "./migrate.ts";
import type { MigrationClientLike, PulledWorkspaceBundle } from "./types.ts";

const NOW = "2026-12-10T09:00:00.000Z";

function createTestClient(
  bundle: PulledWorkspaceBundle,
  pushedOps: SyncMutationOp[],
): MigrationClientLike {
  return {
    auth: {
      whoami() {
        return Promise.resolve({
          workspaceId: bundle.workspace!.id,
          principalKind: "user",
          tokenId: null,
          userId: asUserId("usr_remote"),
        });
      },
    },
    sync: {
      pull(_input: SyncPullRequest) {
        const entries: SyncPullEntityRecord[] = [];
        let seq = 1;
        const add = (entityType: SyncEntityType, entityId: string, data: unknown) => {
          entries.push({ entityType, entityId, op: "put", syncSeq: seq++, data });
        };
        if (bundle.workspace) add("workspace", bundle.workspace.id, bundle.workspace);
        for (const s of bundle.spaces) add("space", s.id, s);
        for (const sc of bundle.spacePropertySchemas) add("space_property_schema", sc.id, sc);
        for (const t of bundle.templates) add("document_template", t.id, t);
        for (const d of bundle.documents) add("document", d.id, d);
        for (const n of bundle.outlineNodes) add("outline_node", n.id, n);
        for (const h of bundle.highlights) add("document_highlight", h.id, h);
        for (const c of bundle.highlightComments) add("highlight_comment", c.id, c);
        for (const v of bundle.savedViews) add("saved_view", v.id, v);
        for (const tag of bundle.workspaceTags) add("workspace_tag", tag.tagKey, tag);
        for (const p of bundle.preferences) add("user_preferences", p.principalKey, p);
        for (const a of bundle.attachments) add("attachment_meta", a.id, a);
        return Promise.resolve({
          protocolVersion: 1,
          serverInstanceId: "srv_mig",
          syncEpoch: "ep_mig",
          serverCurrentSeq: seq,
          scopeHash: "scope_mig",
          entries,
          hasMore: false,
          nextCursor: null,
          appliedSeq: seq,
        });
      },
      push(input: SyncPushRequest) {
        const results = input.mutations.map((env) => {
          pushedOps.push(env.op);
          return { mutationId: env.mutationId, status: "applied" as const };
        });
        return Promise.resolve({
          protocolVersion: 1,
          syncEpoch: "ep_mig",
          serverCurrentSeq: pushedOps.length,
          results,
        });
      },
      uploadBlobChunk() {
        return Promise.reject(new Error("unexpected chunk upload"));
      },
      getOversizeEntity() {
        return Promise.reject(new Error("unexpected oversize pull"));
      },
    },
    attachments: {
      download() {
        return Promise.reject(new Error("unexpected attachment download"));
      },
      upload() {
        return Promise.reject(new Error("unexpected attachment upload"));
      },
    },
  };
}

describe("Wave 4A desktop migration fidelity", () => {
  test("preserves doc.{icon,docStatus}, highlight.anchorKind, remapped task sourceDocId/sourceHighlightId, workspace_tag, and CanonicalFilterRule spaces", async () => {
    const wsLocal = asWorkspaceId("ws_local_w4a");
    const wsRemote = asWorkspaceId("ws_remote_w4a");
    const spcCollide = asSpaceId("spc_collide_01abcdefghijklm");
    const docCollide = asDocumentId("doc_clip_01abcdefghijklmnop");
    const docOutline = asDocumentId("doc_outline_01abcdefghijklm");
    const hlDoc = asHighlightId("hl_doc_01abcdefghijklmnopqr");
    const nodeProvenance = asOutlineNodeId("nod_prov_01abcdefghijklmnop");
    const viewRule = asSavedViewId("view_rule_01abcdefghijklmno");

    const space: Space = {
      id: spcCollide,
      workspaceId: wsLocal,
      parentId: null,
      slug: "research",
      name: "Research",
      sortOrder: 0,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const clipDoc: DocumentRecord = {
      id: docCollide,
      workspaceId: wsLocal,
      spaceId: spcCollide,
      kind: "clip",
      visibility: "user",
      title: "Architecture Source",
      slug: "architecture-source",
      icon: "📚",
      docStatus: "evergreen",
      dailyDate: null,
      excerpt: "Reference excerpt",
      tags: ["architecture"],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      contentMarkdown: "# Architecture Source",
      contentText: "Architecture Source",
    };

    const outlineDoc: DocumentRecord = {
      ...clipDoc,
      id: docOutline,
      kind: "outline",
      title: "Sprint Plan",
      slug: "sprint-plan",
      icon: "Rocket",
      docStatus: "active",
      contentMarkdown: "",
      contentText: "",
    };

    const docDiscussion: DocumentHighlight = {
      id: hlDoc,
      workspaceId: wsLocal,
      documentId: docCollide,
      anchorKind: "document",
      quote: "",
      prefixContext: "",
      suffixContext: "",
      color: "blue",
      noteMarkdown: "Whole-document synthesis note",
      bindingId: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const taskNode: OutlineNode = {
      id: nodeProvenance,
      documentId: docOutline,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Follow up provenance",
      contentText: "Follow up provenance",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      sourceDocId: docCollide,
      sourceHighlightId: hlDoc,
      mirrorOfNodeId: null,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };

    const savedView: SavedView = {
      id: viewRule,
      workspaceId: wsLocal,
      name: "Space Filter View",
      filter: {
        rules: [{ dimId: "space", operator: "is", values: [spcCollide] }],
        taskFilter: {
          spaceId: spcCollide,
          rules: [{ dimId: "space", operator: "is_any_of", values: [spcCollide, "spc_other"] }],
        },
      },
      displayMode: "table",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const tagMeta: WorkspaceTagMeta = {
      workspaceId: wsLocal,
      tagKey: "architecture",
      displayName: "Architecture",
      color: "indigo",
      icon: "Layers",
      description: "Core system design notes",
      createdAt: NOW,
      updatedAt: NOW,
    };

    const localBundle: PulledWorkspaceBundle = {
      workspace: {
        id: wsLocal,
        slug: "local",
        name: "Local",
        ownerUserId: asUserId("usr_local"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      spaces: [space],
      spacePropertySchemas: [],
      templates: [],
      documents: [clipDoc, outlineDoc],
      outlineNodes: [taskNode],
      highlights: [docDiscussion],
      highlightComments: [],
      savedViews: [savedView],
      workspaceTags: [tagMeta],
      preferences: [
        {
          principalKey: "user:usr_local",
          preferences: cloneDefaultUserPreferences(),
          updatedAt: NOW,
        },
      ],
      attachments: [],
    };

    // Colliding space/doc/highlight IDs on remote force idMap remapping during merge_existing.
    const remoteBundle: PulledWorkspaceBundle = {
      workspace: {
        id: wsRemote,
        slug: "remote",
        name: "Remote",
        ownerUserId: asUserId("usr_remote"),
        createdAt: NOW,
        updatedAt: NOW,
      },
      spaces: [{ ...space, workspaceId: wsRemote, slug: "research" }],
      spacePropertySchemas: [],
      templates: [],
      documents: [{ ...clipDoc, workspaceId: wsRemote }],
      outlineNodes: [],
      highlights: [{ ...docDiscussion, workspaceId: wsRemote }],
      highlightComments: [],
      savedViews: [],
      workspaceTags: [],
      preferences: [],
      attachments: [],
    };

    const pushedOps: SyncMutationOp[] = [];
    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: createTestClient(localBundle, []),
      remoteClient: createTestClient(remoteBundle, pushedOps),
    });

    const mappedSpaceId = result.idMap.get(spcCollide);
    const mappedClipDocId = result.idMap.get(docCollide);
    const mappedHlId = result.idMap.get(hlDoc);
    expect(mappedSpaceId).toBeDefined();
    expect(mappedSpaceId).not.toBe(spcCollide);
    expect(mappedClipDocId).not.toBe(docCollide);
    expect(mappedHlId).not.toBe(hlDoc);

    const docCreates = pushedOps.filter((op) => op.kind === "document.create");
    const clipCreate = docCreates.find((op) => op.input.kind === "clip");
    const outlineCreate = docCreates.find((op) => op.input.kind === "outline");
    expect(clipCreate?.input.icon).toBe("📚");
    expect(clipCreate?.input.docStatus).toBe("evergreen");
    expect(outlineCreate?.input.icon).toBe("Rocket");
    expect(outlineCreate?.input.docStatus).toBe("active");

    const hlCreate = pushedOps.find((op) => op.kind === "highlight.create");
    expect(hlCreate?.input.anchorKind).toBe("document");
    expect(hlCreate?.input.quote).toBe("");
    expect(hlCreate?.input.noteMarkdown).toBe("Whole-document synthesis note");

    const outlineBatch = pushedOps.find((op) => op.kind === "outline.batch");
    const firstCreateOp = outlineBatch?.operations[0];
    expect(firstCreateOp?.op).toBe("create");
    if (firstCreateOp?.op === "create") {
      expect(firstCreateOp.sourceDocId).toBe(asDocumentId(mappedClipDocId!));
      expect(firstCreateOp.sourceHighlightId).toBe(asHighlightId(mappedHlId!));
    }

    const viewUpsert = pushedOps.find((op) => op.kind === "saved_view.upsert");
    expect(viewUpsert?.input.filter?.rules?.[0]?.values).toEqual([mappedSpaceId!]);
    expect(viewUpsert?.input.filter?.taskFilter?.spaceId).toBe(asSpaceId(mappedSpaceId!));
    expect(viewUpsert?.input.filter?.taskFilter?.rules?.[0]?.values).toEqual([
      mappedSpaceId!,
      "spc_other",
    ]);

    const tagUpsert = pushedOps.find((op) => op.kind === "tag.upsert_meta");
    expect(tagUpsert).toEqual({
      kind: "tag.upsert_meta",
      entityId: "architecture",
      input: {
        displayName: "Architecture",
        color: "indigo",
        icon: "Layers",
        description: "Core system design notes",
      },
    });
    expect(result.migratedEntitiesByType.workspaceTags).toBe(1);
  });
});
