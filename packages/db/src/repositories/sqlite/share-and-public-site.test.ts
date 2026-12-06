import { describe, expect, test } from "bun:test";
import { asDocumentId, asShareLinkId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import {
  expectInkadeError,
  seedTestDocument,
  withTestDb,
} from "../../test-helpers/sqlite-harness.ts";

describe("SqliteShareRepo & SqlitePublicSiteRepo integration contracts", () => {
  test("SqliteShareRepo validates missing docs, resolves tokens, revokes idempotently, and filters active links", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const otherWs = await repos.workspace.ensureWorkspace({
        slug: "other-share-ws",
        name: "Other Share WS",
        ownerUserId: "usr_other",
      });
      const doc = await seedTestDocument(ctx, { title: "Shared Architecture Note" });

      // Non-existent or cross-workspace document must fail with NOT_FOUND
      await expectInkadeError(
        repos.share.createShareLink(workspace.id, {
          documentId: asDocumentId("doc_does_not_exist"),
          token: "shr_tok_missing",
        }),
        "NOT_FOUND",
      );

      await expectInkadeError(
        repos.share.createShareLink(otherWs.id, {
          documentId: doc.id,
          token: "shr_tok_cross_ws",
        }),
        "NOT_FOUND",
      );

      // Create 3 links: perpetual active, future active, already expired, and one to revoke
      const perpetual = await repos.share.createShareLink(workspace.id, {
        documentId: doc.id,
        token: "tok_perpetual_1",
        expiresAt: null,
      });
      const future = await repos.share.createShareLink(workspace.id, {
        documentId: doc.id,
        token: "tok_future_1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      const expired = await repos.share.createShareLink(workspace.id, {
        documentId: doc.id,
        token: "tok_expired_1",
        expiresAt: "2020-01-01T00:00:00.000Z",
      });
      const toRevoke = await repos.share.createShareLink(workspace.id, {
        documentId: doc.id,
        token: "tok_revoked_1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });

      // getShareLinkByToken lookup + null miss
      expect((await repos.share.getShareLinkByToken("tok_perpetual_1"))?.id).toBe(perpetual.id);
      expect(await repos.share.getShareLinkByToken("tok_unknown")).toBeNull();
      expect(await repos.share.getShareLinkById(otherWs.id, perpetual.id)).toBeNull();

      // revokeShareLink is idempotent (second revoke preserves original revokedAt)
      const revoked1 = await repos.share.revokeShareLink(workspace.id, toRevoke.id);
      expect(revoked1.revokedAt).not.toBeNull();
      const revoked2 = await repos.share.revokeShareLink(workspace.id, toRevoke.id);
      expect(revoked2.revokedAt).toBe(revoked1.revokedAt);

      // Revoking unknown or cross-workspace share link throws NOT_FOUND
      await expectInkadeError(
        repos.share.revokeShareLink(otherWs.id, perpetual.id),
        "NOT_FOUND",
      );
      await expectInkadeError(
        repos.share.revokeShareLink(workspace.id, asShareLinkId("shr_missing")),
        "NOT_FOUND",
      );

      // listActiveShareLinksByWorkspace excludes both revoked and expired links
      const active = await repos.share.listActiveShareLinksByWorkspace(workspace.id);
      expect(active.map((l) => l.id).sort()).toEqual([future.id, perpetual.id].sort());
      expect(active.some((l) => l.id === expired.id)).toBe(false);
      expect(active.some((l) => l.id === toRevoke.id)).toBe(false);

      // listShareLinks returns all 4 for the doc and stays workspace-isolated
      expect(await repos.share.listShareLinks(workspace.id, doc.id)).toHaveLength(4);
      expect(await repos.share.listActiveShareLinksByWorkspace(otherWs.id)).toEqual([]);
    });
  });

  test("SqlitePublicSiteRepo enforces global slug uniqueness, workspace isolation, and NOT_FOUND guards", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const otherWs = await repos.workspace.ensureWorkspace({
        slug: "other-site-ws",
        name: "Other Site WS",
        ownerUserId: "usr_other",
      });

      const site = await repos.publicSite.createPublicSite(workspace.id, {
        slug: "eng-garden",
        title: "Engineering Garden",
        subtitle: "Public notes",
        sourceType: "space",
        sourceId: DEFAULT_SPACE_IDS.research,
        exposedFields: ["status", "rating"],
        enableRss: true,
        enabled: true,
      });

      expect((await repos.publicSite.getPublicSiteBySlug("Eng Garden"))?.id).toBe(site.id);
      expect(await repos.publicSite.getPublicSiteById(otherWs.id, site.id)).toBeNull();
      expect(await repos.publicSite.listPublicSites(otherWs.id)).toEqual([]);

      // Duplicate slug rejected with CONFLICT (even from another workspace)
      await expectInkadeError(
        repos.publicSite.createPublicSite(otherWs.id, {
          slug: "eng-garden",
          title: "Hijack Attempt",
          sourceType: "space",
          sourceId: DEFAULT_SPACE_IDS.research,
        }),
        "CONFLICT",
      );

      // Cross-workspace update / delete rejected with NOT_FOUND
      await expectInkadeError(
        repos.publicSite.updatePublicSite(otherWs.id, site.id, { title: "Cross Edit" }),
        "NOT_FOUND",
      );
      await expectInkadeError(
        repos.publicSite.deletePublicSite(otherWs.id, site.id),
        "NOT_FOUND",
      );

      const updated = await repos.publicSite.updatePublicSite(workspace.id, site.id, {
        title: "Engineering Handbook",
        enabled: false,
      });
      expect(updated.title).toBe("Engineering Handbook");
      expect(updated.enabled).toBe(false);

      await repos.publicSite.deletePublicSite(workspace.id, site.id);
      expect(await repos.publicSite.getPublicSiteById(workspace.id, site.id)).toBeNull();
    });
  });
});
