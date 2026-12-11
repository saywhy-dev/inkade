import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asShareLinkId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  InkadeError,
  type WorkspaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { workspaces } from "../../schema/sqlite.ts";
import { createSqliteDocumentRepo } from "./document.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqlitePublicSiteRepo } from "./public-site.repo.ts";
import { createSqliteShareRepo } from "./share.repo.ts";
import { createSqliteSpaceRepo } from "./space.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

async function expectErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  let actual: string | null = null;
  try {
    await promise;
  } catch (err) {
    actual = err instanceof InkadeError ? err.code : String(err);
  }
  expect(actual).toBe(expectedCode);
}

function setupShareEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const ctx: SqliteRepoContext = {
    sqlite,
    db,
    tx: new SqliteTransactionRunner(sqlite),
  };
  const insertWorkspace = (id: WorkspaceId, slug: string, name: string, ownerUserId = "usr_owner") => {
    const ts = "2026-04-12T00:00:00.000Z";
    db.insert(workspaces)
      .values({ id, slug, name, ownerUserId: asUserId(ownerUserId), createdAt: ts, updatedAt: ts })
      .run();
    return id;
  };

  return {
    sqlite,
    insertWorkspace,
    spaceRepo: createSqliteSpaceRepo(ctx),
    docRepo: createSqliteDocumentRepo(ctx),
    shareRepo: createSqliteShareRepo(ctx),
    publicSiteRepo: createSqlitePublicSiteRepo(ctx),
  };
}

describe("SqliteShareRepo & SqlitePublicSiteRepo integration contracts", () => {
  test("SqliteShareRepo validates missing docs, resolves tokens, revokes idempotently, and filters active links", async () => {
    const env = setupShareEnv();
    try {
      const ws1 = env.insertWorkspace(asWorkspaceId("ws_share_1"), "share-1", "Share 1");
      const ws2 = env.insertWorkspace(asWorkspaceId("ws_share_2"), "other-share-ws", "Other Share WS", "usr_other");
      const research = await env.spaceRepo.createSpace(ws1, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });
      const doc = await env.docRepo.createDocument(ws1, {
        spaceId: research.id,
        kind: "article",
        title: "Shared Architecture Note",
        contentMarkdown: "Body",
      });

      // Non-existent or cross-workspace document must fail with NOT_FOUND
      await expectErrorCode(
        env.shareRepo.createShareLink(ws1, {
          documentId: asDocumentId("doc_does_not_exist"),
          token: "shr_tok_missing",
        }),
        "NOT_FOUND",
      );

      await expectErrorCode(
        env.shareRepo.createShareLink(ws2, {
          documentId: doc.id,
          token: "shr_tok_cross_ws",
        }),
        "NOT_FOUND",
      );

      // Create 4 links: perpetual active, future active, already expired, and one to revoke
      const perpetual = await env.shareRepo.createShareLink(ws1, {
        documentId: doc.id,
        token: "tok_perpetual_1",
        expiresAt: null,
      });
      const future = await env.shareRepo.createShareLink(ws1, {
        documentId: doc.id,
        token: "tok_future_1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      const expired = await env.shareRepo.createShareLink(ws1, {
        documentId: doc.id,
        token: "tok_expired_1",
        expiresAt: "2020-01-01T00:00:00.000Z",
      });
      const toRevoke = await env.shareRepo.createShareLink(ws1, {
        documentId: doc.id,
        token: "tok_revoked_1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });

      // getShareLinkByToken lookup + null miss
      expect((await env.shareRepo.getShareLinkByToken("tok_perpetual_1"))?.id).toBe(perpetual.id);
      expect(await env.shareRepo.getShareLinkByToken("tok_unknown")).toBeNull();
      expect(await env.shareRepo.getShareLinkById(ws2, perpetual.id)).toBeNull();

      // revokeShareLink is idempotent (second revoke preserves original revokedAt)
      const revoked1 = await env.shareRepo.revokeShareLink(ws1, toRevoke.id);
      expect(revoked1.revokedAt).not.toBeNull();
      const revoked2 = await env.shareRepo.revokeShareLink(ws1, toRevoke.id);
      expect(revoked2.revokedAt).toBe(revoked1.revokedAt);

      // Revoking unknown or cross-workspace share link throws NOT_FOUND
      await expectErrorCode(env.shareRepo.revokeShareLink(ws2, perpetual.id), "NOT_FOUND");
      await expectErrorCode(
        env.shareRepo.revokeShareLink(ws1, asShareLinkId("shr_missing")),
        "NOT_FOUND",
      );

      // listActiveShareLinksByWorkspace excludes both revoked and expired links
      const active = await env.shareRepo.listActiveShareLinksByWorkspace(ws1);
      expect(active.map((l) => l.id).sort()).toEqual([future.id, perpetual.id].sort());
      expect(active.some((l) => l.id === expired.id)).toBe(false);
      expect(active.some((l) => l.id === toRevoke.id)).toBe(false);

      // listShareLinks returns all 4 for the doc and stays workspace-isolated
      expect(await env.shareRepo.listShareLinks(ws1, doc.id)).toHaveLength(4);
      expect(await env.shareRepo.listActiveShareLinksByWorkspace(ws2)).toEqual([]);
    } finally {
      env.sqlite.close();
    }
  });

  test("SqlitePublicSiteRepo enforces global slug uniqueness, workspace isolation, and NOT_FOUND guards", async () => {
    const env = setupShareEnv();
    try {
      const ws1 = env.insertWorkspace(asWorkspaceId("ws_site_1"), "site-1", "Site 1");
      const ws2 = env.insertWorkspace(asWorkspaceId("ws_site_2"), "other-site-ws", "Other Site WS", "usr_other");
      const research = await env.spaceRepo.createSpace(ws1, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });

      const site = await env.publicSiteRepo.createPublicSite(ws1, {
        slug: "eng-garden",
        title: "Engineering Garden",
        subtitle: "Public notes",
        sourceType: "space",
        sourceId: research.id,
        exposedFields: ["status", "rating"],
        enableRss: true,
        enabled: true,
      });

      expect((await env.publicSiteRepo.getPublicSiteBySlug("Eng Garden"))?.id).toBe(site.id);
      expect(await env.publicSiteRepo.getPublicSiteById(ws2, site.id)).toBeNull();
      expect(await env.publicSiteRepo.listPublicSites(ws2)).toEqual([]);

      // Duplicate slug rejected with CONFLICT (even from another workspace)
      await expectErrorCode(
        env.publicSiteRepo.createPublicSite(ws2, {
          slug: "eng-garden",
          title: "Hijack Attempt",
          sourceType: "space",
          sourceId: research.id,
        }),
        "CONFLICT",
      );

      // Cross-workspace update / delete rejected with NOT_FOUND
      await expectErrorCode(
        env.publicSiteRepo.updatePublicSite(ws2, site.id, { title: "Cross Edit" }),
        "NOT_FOUND",
      );
      await expectErrorCode(env.publicSiteRepo.deletePublicSite(ws2, site.id), "NOT_FOUND");

      const updated = await env.publicSiteRepo.updatePublicSite(ws1, site.id, {
        title: "Engineering Handbook",
        enabled: false,
      });
      expect(updated.title).toBe("Engineering Handbook");
      expect(updated.enabled).toBe(false);

      await env.publicSiteRepo.deletePublicSite(ws1, site.id);
      expect(await env.publicSiteRepo.getPublicSiteById(ws1, site.id)).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });
});
