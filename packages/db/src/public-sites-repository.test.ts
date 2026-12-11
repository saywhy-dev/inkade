import { describe, expect, test } from "bun:test";
import { asOutlineNodeId, asSpaceId, asUserId, asWorkspaceId, InkadeError } from "@inkade/core";
import { createSqliteDatabase } from "./client.ts";
import { createSqliteDocumentRepo } from "./repositories/sqlite/document.repo.ts";
import { createSqliteEntityLinkRepo } from "./repositories/sqlite/entity-link.repo.ts";
import type { SqliteRepoContext } from "./repositories/sqlite/helpers/index.ts";
import { createSqliteOutlineRepo } from "./repositories/sqlite/outline.repo.ts";
import { createSqlitePublicSiteRepo } from "./repositories/sqlite/public-site.repo.ts";
import { createSqliteSpaceRepo } from "./repositories/sqlite/space.repo.ts";
import { SqliteTransactionRunner } from "./repositories/sqlite/transaction.ts";
import { workspaces } from "./schema/sqlite.ts";

function setupPublicSitesEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const ctx: SqliteRepoContext = {
    sqlite,
    db,
    tx: new SqliteTransactionRunner(sqlite),
  };
  const ts = "2026-11-25T00:00:00.000Z";
  const wsId = asWorkspaceId("ws_public_sites_test");
  db.insert(workspaces)
    .values({
      id: wsId,
      slug: "public-sites-test",
      name: "Public Sites Test",
      ownerUserId: asUserId("usr_owner"),
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  return {
    sqlite,
    wsId,
    spaceRepo: createSqliteSpaceRepo(ctx),
    publicSiteRepo: createSqlitePublicSiteRepo(ctx),
    docRepo: createSqliteDocumentRepo(ctx),
    outlineRepo: createSqliteOutlineRepo(ctx),
    entityLinkRepo: createSqliteEntityLinkRepo(ctx),
  };
}

describe("Digital Garden public_sites and Workspace Graph DB queries", () => {
  test("supports public_sites CRUD with unique slug enforcement", async () => {
    const env = setupPublicSitesEnv();
    try {
      const researchSpace = await env.spaceRepo.createSpace(
        env.wsId,
        { slug: "research", name: "Research" },
        { id: asSpaceId("spc_research") },
      );

      const created = await env.publicSiteRepo.createPublicSite(env.wsId, {
        slug: "research-garden",
        title: "Research Garden",
        subtitle: "Public field notes",
        sourceType: "space",
        sourceId: researchSpace.id,
        exposedFields: ["status", "category"],
        enableRss: true,
        enabled: true,
      });

      expect(created.id.startsWith("site_")).toBe(true);
      expect(created.slug).toBe("research-garden");
      expect(created.exposedFields).toEqual(["status", "category"]);

      let duplicateCode: string | null = null;
      try {
        await env.publicSiteRepo.createPublicSite(env.wsId, {
          slug: "research-garden",
          title: "Duplicate Slug",
          subtitle: "",
          sourceType: "space",
          sourceId: researchSpace.id,
          exposedFields: [],
          enableRss: false,
          enabled: true,
        });
      } catch (err) {
        duplicateCode = err instanceof InkadeError ? err.code : "ERROR";
      }
      expect(duplicateCode).toBe("CONFLICT");

      const bySlug = await env.publicSiteRepo.getPublicSiteBySlug("research-garden");
      expect(bySlug?.id).toBe(created.id);

      const updated = await env.publicSiteRepo.updatePublicSite(env.wsId, created.id, {
        title: "Updated Garden",
        enabled: false,
        exposedFields: ["status"],
      });
      expect(updated.title).toBe("Updated Garden");
      expect(updated.enabled).toBe(false);
      expect(updated.exposedFields).toEqual(["status"]);

      const listed = await env.publicSiteRepo.listPublicSites(env.wsId);
      expect(listed).toHaveLength(1);

      await env.publicSiteRepo.deletePublicSite(env.wsId, created.id);
      expect(await env.publicSiteRepo.getPublicSiteById(env.wsId, created.id)).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  test("lists resolved explicit entity links and cross-document mirror node pairs", async () => {
    const env = setupPublicSitesEnv();
    try {
      const researchSpace = await env.spaceRepo.createSpace(
        env.wsId,
        { slug: "research", name: "Research" },
        { id: asSpaceId("spc_research") },
      );
      const inboxSpace = await env.spaceRepo.createSpace(
        env.wsId,
        { slug: "inbox", name: "Inbox" },
        { id: asSpaceId("spc_inbox") },
      );

      const docA = await env.docRepo.createDocument(env.wsId, {
        spaceId: researchSpace.id,
        kind: "article",
        title: "Alpha Note",
        contentMarkdown: "Links to [[Beta Note]].",
        tags: ["graph"],
        pinned: false,
      });
      const docB = await env.docRepo.createDocument(env.wsId, {
        spaceId: researchSpace.id,
        kind: "outline",
        title: "Beta Note",
        contentMarkdown: "",
        tags: ["graph"],
        pinned: false,
      });
      await env.entityLinkRepo.syncOutgoingEntityLinks(
        env.wsId,
        { entityType: "document", entityId: docA.id },
        researchSpace.id,
        docA.contentMarkdown,
      );

      const sourceNode = await env.outlineRepo.createOutlineNode(env.wsId, {
        documentId: docB.id,
        contentMarkdown: "Canonical node",
      });

      const docC = await env.docRepo.createDocument(env.wsId, {
        spaceId: inboxSpace.id,
        kind: "outline",
        title: "Gamma Outline",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      await env.outlineRepo.createOutlineNode(env.wsId, {
        documentId: docC.id,
        contentMarkdown: "Mirror of canonical node",
        mirrorOfNodeId: asOutlineNodeId(sourceNode.id),
      });

      const explicitLinks = await env.entityLinkRepo.listWorkspaceEdges(env.wsId);
      expect(explicitLinks).toEqual([
        {
          srcType: "document",
          srcId: docA.id,
          srcSpaceId: researchSpace.id,
          dstType: "document",
          dstId: docB.id,
          dstSpaceId: researchSpace.id,
          relationKind: "wikilink",
        },
      ]);

      const mirrorPairs = await env.outlineRepo.listWorkspaceMirrorNodePairs(env.wsId);
      expect(mirrorPairs).toEqual([
        {
          mirrorDocumentId: docC.id,
          targetDocumentId: docB.id,
          mirrorOfNodeId: sourceNode.id,
        },
      ]);
    } finally {
      env.sqlite.close();
    }
  });
});
