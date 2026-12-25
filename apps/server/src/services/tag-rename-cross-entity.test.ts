import { afterEach, describe, expect, test } from "bun:test";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";

const bundles: SqliteDatabaseBundle[] = [];
registerAutoCleanup();
afterEach(() => {
  while (bundles.length > 0) bundles.pop()?.sqlite.close();
});

describe("cross-entity tag rename", () => {
  test("renames one tag atomically across entity_tags, saved views and API token tagAllowlist", async () => {
    const dbBundle = createSqliteDatabase(":memory:");
    bundles.push(dbBundle);
    const { instance: { services } } = await createTestApp({ dbBundle, localAutoAuth: true });
    // A second kernel over the same handle: this pins the kernel-store atomic rename contract
    // directly, without depending on the app container's internal shape.
    const kernel = createInkadeDbKernel(dbBundle.sqlite, dbBundle.db);
    const sqlite = dbBundle.sqlite;
    const principal = makeOwnerPrincipal();
    const workspaceId = principal.workspaceId;
    const source = "legacy-alpha";
    const target = "modern-alpha";

    const document = await services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Tagged outline document",
    });
    const outline = await services.outline.createNode(principal, {
      documentId: document.id,
      contentMarkdown: "Tagged outline node",
    });
    const task = await services.task.createTask(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Tagged task",
      parseQuickSyntax: false,
    });
    const project = await services.project.createProject(principal, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      name: "Tagged project",
    });
    const entities = [
      { entityType: "document" as const, entityId: document.id },
      { entityType: "outline_node" as const, entityId: outline.id },
      { entityType: "task" as const, entityId: task.id },
      { entityType: "project" as const, entityId: project.id },
    ];
    for (const entity of entities) {
      await services.tag.attachTag(principal, { ...entity, tagKey: source });
    }

    const token = await services.token.createToken(principal, {
      name: "legacy tag observer",
      scope: {
        permission: "read",
        spaceIds: "*",
        tagAllowlist: [source],
      },
    });
    const view = await services.savedView.createView(principal, {
      targetEntityType: "document",
      name: "Legacy tag view",
      filter: { tag: source },
    });

    const oldRows = sqlite
      .query<{ cnt: number }, [string, string]>(
        "SELECT COUNT(*) AS cnt FROM entity_tags WHERE workspace_id = ? AND tag_key = ? AND deleted_at IS NULL",
      )
      .get(workspaceId, source);
    expect(oldRows?.cnt).toBe(entities.length);

    // One kernel-store atomic transaction covers all four entity types + saved views + token tagAllowlist.
    const result = await kernel.object.renameOrMergeTag(workspaceId, source, target, { displayName: target });
    expect(result.tag.tagKey).toBe(target);
    expect(result.affectedEntities).toHaveLength(entities.length);
    expect(new Set(result.affectedEntities.map((e) => e.entityType))).toEqual(
      new Set(["document", "outline_node", "task", "project"]),
    );
    expect(result.updatedSavedViewIds).toContain(view.id);

    const oldAfter = sqlite
      .query<{ cnt: number }, [string, string]>(
        "SELECT COUNT(*) AS cnt FROM entity_tags WHERE workspace_id = ? AND tag_key = ? AND deleted_at IS NULL",
      )
      .get(workspaceId, source);
    const newAfter = sqlite
      .query<{ cnt: number }, [string, string]>(
        "SELECT COUNT(*) AS cnt FROM entity_tags WHERE workspace_id = ? AND tag_key = ? AND deleted_at IS NULL",
      )
      .get(workspaceId, target);
    expect(oldAfter?.cnt).toBe(0);
    expect(newAfter?.cnt).toBe(entities.length);

    const tokenRow = sqlite
      .query<{ scope_json: string }, [string]>("SELECT scope_json FROM api_tokens WHERE workspace_id = ?")
      .get(workspaceId);
    expect(tokenRow?.scope_json).toContain(target);
    expect(tokenRow?.scope_json).not.toContain(source);
    expect(token.token.id.length).toBeGreaterThan(0);

    const viewRow = sqlite
      .query<{ filter_json: string }, [string, string]>(
        "SELECT filter_json FROM saved_views WHERE workspace_id = ? AND id = ?",
      )
      .get(workspaceId, view.id);
    expect(viewRow?.filter_json).toContain(target);
    expect(viewRow?.filter_json).not.toContain(source);

    const listed = await kernel.object.listEntityTags(workspaceId, {
      entityType: "document",
      entityId: document.id,
    });
    expect(listed.map((row) => row.tagKey)).toContain(target);
    expect(listed.map((row) => row.tagKey)).not.toContain(source);

    // Service entrypoint (`TagService.updateTag`) also renames across document/task/project + saved views + token scope.
    const svcSource = "svc-rename-old";
    const svcTarget = "svc-rename-new";
    await services.tag.attachTag(principal, { entityType: "document", entityId: document.id, tagKey: svcSource });
    await services.tag.attachTag(principal, { entityType: "task", entityId: task.id, tagKey: svcSource });
    await services.tag.attachTag(principal, { entityType: "project", entityId: project.id, tagKey: svcSource });
    await services.token.createToken(principal, {
      name: "svc rename token",
      scope: { permission: "read", spaceIds: "*", tagAllowlist: [svcSource] },
    });
    const svcResult = await services.tag.updateTag(principal, svcSource, {
      renameTo: svcTarget,
      displayName: svcTarget,
    });
    expect(svcResult.tag.tagKey).toBe(svcTarget);
    expect(svcResult.affectedEntityCount).toBe(3);
  });

  test("renames and removes inline #tags immediately following CJK fullwidth punctuation without touching URL fragments", async () => {
    const dbBundle = createSqliteDatabase(":memory:");
    bundles.push(dbBundle);
    const { instance: { services } } = await createTestApp({ dbBundle, localAutoAuth: true });
    const principal = makeOwnerPrincipal();
    const doc = await services.document.createDocument(principal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "CJK inline tag doc",
      tags: ["old-cjk-tag"],
      contentMarkdown:
        "ASCII #old-cjk-tag and 中文：#old-cjk-tag，（#old-cjk-tag）、#old-cjk-tag；#old-cjk-tag「#old-cjk-tag」 [#old-cjk-tag](https://example.com) [[#old-cjk-tag]] https://a.com/#old-cjk-tag foo#old-cjk-tag",
    });

    await services.tag.updateTag(principal, "old-cjk-tag", {
      renameTo: "new-cjk-tag",
      displayName: "new-cjk-tag",
    });
    const renamed = await services.document.getDocument(principal, doc.id);
    expect(renamed.contentMarkdown).toBe(
      "ASCII #new-cjk-tag and 中文：#new-cjk-tag，（#new-cjk-tag）、#new-cjk-tag；#new-cjk-tag「#new-cjk-tag」 [#old-cjk-tag](https://example.com) [[#old-cjk-tag]] https://a.com/#old-cjk-tag foo#old-cjk-tag",
    );

    await services.tag.deleteTag(principal, "new-cjk-tag");
    const deleted = await services.document.getDocument(principal, doc.id);
    expect(deleted.contentMarkdown).toContain("中文：，（）");
    expect(deleted.contentMarkdown).not.toContain("#new-cjk-tag");
    expect(deleted.contentMarkdown).toContain("[#old-cjk-tag](https://example.com)");
    expect(deleted.contentMarkdown).toContain("[[#old-cjk-tag]]");
    expect(deleted.contentMarkdown).toContain("https://a.com/#old-cjk-tag");
    expect(deleted.contentMarkdown).toContain("foo#old-cjk-tag");
  });
});
