import { describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  asTemplateId,
  asWorkspaceId,
  computeGuidanceContentHash,
  CONTENT_TRUST_TIERS,
  DOCUMENT_KINDS,
  InkadeError,
} from "@inkade/core";
import { documents, syncChangelog } from "../../../../schema/sqlite.ts";
import { DEFAULT_LOCAL_OWNER_ID } from "../../../../seed.ts";
import { seedTestDocument, withTestDb } from "../../../../test-helpers/sqlite-harness.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";
import { SqliteTransactionRunner } from "../../transaction.ts";
import { assertValidGuidanceDocumentSync } from "./guidance-doc.ts";
import {
  createDocumentTemplateOp,
  deleteDocumentTemplateOp,
  getDefaultDailyTemplateOp,
  getDocumentTemplateByIdOp,
  listDocumentTemplatesOp,
  updateDocumentTemplateOp,
} from "./workspace-templates-ops.ts";

function makeRepoCtx(ctx: {
  readonly sqlite: SqliteRepoContext["sqlite"];
  readonly db: SqliteRepoContext["db"];
}): SqliteRepoContext {
  return {
    sqlite: ctx.sqlite,
    db: ctx.db,
    tx: new SqliteTransactionRunner(ctx.sqlite),
  };
}

function expectSyncInkadeError(fn: () => void, code: InkadeError["code"], messagePart?: string): void {
  try {
    fn();
    throw new Error(`Expected InkadeError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(InkadeError);
    const inkadeErr = err as InkadeError;
    expect(inkadeErr.code).toBe(code);
    if (messagePart) expect(inkadeErr.message).toContain(messagePart);
  }
}

async function expectAsyncInkadeError(
  promise: Promise<unknown>,
  code: InkadeError["code"],
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected InkadeError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(InkadeError);
    expect((err as InkadeError).code).toBe(code);
  }
}

describe("assertValidGuidanceDocumentSync", () => {
  test("short-circuits null/undefined/empty guidanceDocId and rejects missing or cross-workspace docs", async () => {
    await withTestDb(async (env) => {
      const repoCtx = makeRepoCtx(env);
      const otherWs = asWorkspaceId("ws_other_guidance");
      await env.kernel.workspaceAuth.ensureWorkspace({
        id: otherWs,
        slug: "other-guidance",
        name: "Other Guidance",
        ownerUserId: DEFAULT_LOCAL_OWNER_ID,
      });
      const doc = await seedTestDocument(env, {
        kind: DOCUMENT_KINDS.byKey.Article,
        title: "Guide",
        contentMarkdown: "# Hello",
      });
      const digest = computeGuidanceContentHash("Guide", "# Hello");
      env.db
        .update(documents)
        .set({
          trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
          ownerAttestedAt: "2026-12-01T00:00:00.000Z",
          ownerAttestedHash: digest,
        })
        .where(eq(documents.id, doc.id))
        .run();

      expect(() => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, null)).not.toThrow();
      expect(() => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, undefined)).not.toThrow();
      expect(() => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, "")).not.toThrow();

      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, "doc_missing"),
        "NOT_FOUND",
        "doc_missing",
      );
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, otherWs, doc.id),
        "NOT_FOUND",
        doc.id,
      );
    });
  });

  test("validates trashed state, kind, trustTier, attestation timestamp, hex format, and content hash", async () => {
    await withTestDb(async (env) => {
      const repoCtx = makeRepoCtx(env);
      const title = "Engineering Handbook";
      const body = "Follow strict invariants.";
      const digest = computeGuidanceContentHash(title, body);

      const doc = await seedTestDocument(env, {
        kind: DOCUMENT_KINDS.byKey.Article,
        title,
        contentMarkdown: body,
      });

      const patchDoc = (patch: Partial<typeof documents.$inferInsert>): void => {
        env.db.update(documents).set(patch).where(eq(documents.id, doc.id)).run();
      };

      // Valid attested article (with uppercase + surrounding whitespace hash normalization).
      patchDoc({
        trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
        ownerAttestedAt: "2026-12-02T00:00:00.000Z",
        ownerAttestedHash: `  ${digest.toUpperCase()}  `,
      });
      expect(() => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id)).not.toThrow();

      // Drop the AFTER UPDATE invalidation trigger in this isolated in-memory test DB so each
      // TypeScript defense-in-depth guard is exercised independently without ownerAttestedHash
      // being cleared out from under it by the SQLite trigger.
      env.sqlite.exec("DROP TRIGGER IF EXISTS trg_documents_invalidate_guidance_on_trust_drop;");

      // Trashed document rejected.
      patchDoc({ trashedAt: "2026-12-03T00:00:00.000Z" });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
        doc.id,
      );
      patchDoc({ trashedAt: null });

      // Non-article rejected.
      patchDoc({ kind: DOCUMENT_KINDS.byKey.Outline });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
      patchDoc({ kind: DOCUMENT_KINDS.byKey.Article });

      // Non-owner_authored rejected.
      patchDoc({ trustTier: CONTENT_TRUST_TIERS.byKey.AgentAuthored });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
      patchDoc({ trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored });

      // Missing / blank ownerAttestedAt rejected.
      patchDoc({ ownerAttestedAt: null });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
      patchDoc({ ownerAttestedAt: "   " });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
      patchDoc({ ownerAttestedAt: "2026-12-02T00:00:00.000Z" });

      // Invalid hex / short hash / null hash rejected.
      patchDoc({ ownerAttestedHash: null });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
      patchDoc({ ownerAttestedHash: "g".repeat(64) });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
      patchDoc({ ownerAttestedHash: digest.slice(0, 63) });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );

      // Well-formed hex with wrong content hash rejected.
      patchDoc({ ownerAttestedHash: digest.startsWith("0") ? `1${digest.slice(1)}` : `0${digest.slice(1)}` });
      expectSyncInkadeError(
        () => assertValidGuidanceDocumentSync(repoCtx, env.workspace.id, doc.id),
        "VALIDATION_ERROR",
      );
    });
  });
});

describe("workspace-templates-ops", () => {
  test("creates, lists with ordering/kind filter, fetches with workspace isolation, and switches default daily outline", async () => {
    await withTestDb(
      async (env) => {
        const repoCtx = makeRepoCtx(env);
        const wsId = asWorkspaceId("ws_clean_tpl");
        const otherWs = asWorkspaceId("ws_other_tpl");
        await env.kernel.workspaceAuth.ensureWorkspace({
          id: wsId,
          slug: "clean-tpl",
          name: "Clean Templates",
          ownerUserId: DEFAULT_LOCAL_OWNER_ID,
        });
        await env.kernel.workspaceAuth.ensureWorkspace({
          id: otherWs,
          slug: "other-tpl",
          name: "Other Templates",
          ownerUserId: DEFAULT_LOCAL_OWNER_ID,
        });

        expect(await listDocumentTemplatesOp(repoCtx, wsId)).toEqual([]);
        expect(await getDefaultDailyTemplateOp(repoCtx, wsId)).toBeNull();
        expect(await getDocumentTemplateByIdOp(repoCtx, wsId, "tpl_absent")).toBeNull();

        const alpha = await createDocumentTemplateOp(
          repoCtx,
          wsId,
          {
            name: "Alpha Daily",
            kind: DOCUMENT_KINDS.byKey.Outline,
            isDefaultDaily: true,
          },
          { id: "tpl_alpha" },
        );
        expect(alpha.id).toBe(asTemplateId("tpl_alpha"));
        expect(alpha.description).toBe("");
        expect(alpha.contentMarkdown).toBe("");
        expect(alpha.isDefaultDaily).toBe(true);

        // Creating a non-outline template marked isDefaultDaily must NOT clear outline default.
        const articleTpl = await createDocumentTemplateOp(repoCtx, wsId, {
          name: "Article Brief",
          kind: DOCUMENT_KINDS.byKey.Article,
          description: "Brief desc",
          contentMarkdown: "# Brief",
          isDefaultDaily: true,
        });
        expect((await getDefaultDailyTemplateOp(repoCtx, wsId))?.id).toBe(alpha.id);

        // Creating a second outline default clears the first outline default.
        const zeta = await createDocumentTemplateOp(repoCtx, wsId, {
          name: "Zeta Daily",
          kind: DOCUMENT_KINDS.byKey.Outline,
          description: "Daily checklist",
          contentMarkdown: "- Top 3",
          isDefaultDaily: true,
        });
        expect((await getDefaultDailyTemplateOp(repoCtx, wsId))?.id).toBe(zeta.id);
        expect((await getDocumentTemplateByIdOp(repoCtx, wsId, alpha.id))?.isDefaultDaily).toBe(false);
        expect((await getDocumentTemplateByIdOp(repoCtx, wsId, articleTpl.id))?.isDefaultDaily).toBe(false);
        expect(await getDocumentTemplateByIdOp(repoCtx, otherWs, zeta.id)).toBeNull();

        const all = await listDocumentTemplatesOp(repoCtx, wsId);
        // isDefaultDaily DESC puts Zeta first; name ASC puts Alpha Daily before Article Brief.
        expect(all.map((t) => t.id)).toEqual([zeta.id, alpha.id, articleTpl.id]);

        const outlines = await listDocumentTemplatesOp(repoCtx, wsId, DOCUMENT_KINDS.byKey.Outline);
        expect(outlines.map((t) => t.id)).toEqual([zeta.id, alpha.id]);

        // Changelog recorded put events scoped to workspace.
        const putLogs = env.db
          .select()
          .from(syncChangelog)
          .where(
            and(
              eq(syncChangelog.workspaceId, wsId),
              eq(syncChangelog.entityType, "document_template"),
              eq(syncChangelog.entityId, zeta.id),
            ),
          )
          .all();
        expect(putLogs.length).toBe(1);
        expect(putLogs[0]?.op).toBe("put");
        expect(putLogs[0]?.scopeRootType).toBe("workspace");
        expect(putLogs[0]?.scopeRootId).toBe(wsId);
      },
    );
  });

  test("updates with fallback preservation and default toggling, and deletes with changelog and NOT_FOUND checks", async () => {
    await withTestDb(
      async (env) => {
        const repoCtx = makeRepoCtx(env);
        const wsId = env.workspace.id;
        const otherWs = asWorkspaceId("ws_other_tpl_2");
        await env.kernel.workspaceAuth.ensureWorkspace({
          id: otherWs,
          slug: "other-tpl-2",
          name: "Other Templates 2",
          ownerUserId: DEFAULT_LOCAL_OWNER_ID,
        });

        await expectAsyncInkadeError(
          updateDocumentTemplateOp(repoCtx, wsId, "tpl_missing", { name: "Nope" }),
          "NOT_FOUND",
        );
        await expectAsyncInkadeError(
          deleteDocumentTemplateOp(repoCtx, wsId, "tpl_missing"),
          "NOT_FOUND",
        );

        const first = await createDocumentTemplateOp(repoCtx, wsId, {
          name: "First Daily",
          kind: DOCUMENT_KINDS.byKey.Outline,
          description: "desc 1",
          contentMarkdown: "body 1",
          isDefaultDaily: true,
        });
        const second = await createDocumentTemplateOp(repoCtx, wsId, {
          name: "Second",
          kind: DOCUMENT_KINDS.byKey.Outline,
          description: "desc 2",
          contentMarkdown: "body 2",
          isDefaultDaily: false,
        });

        // Cross-workspace update/delete fail closed with NOT_FOUND.
        await expectAsyncInkadeError(
          updateDocumentTemplateOp(repoCtx, otherWs, first.id, { name: "Hijack" }),
          "NOT_FOUND",
        );
        await expectAsyncInkadeError(
          deleteDocumentTemplateOp(repoCtx, otherWs, first.id),
          "NOT_FOUND",
        );

        // Partial update preserves unspecified fields.
        const renamed = await updateDocumentTemplateOp(repoCtx, wsId, first.id, {
          name: "First Renamed",
        });
        expect(renamed.name).toBe("First Renamed");
        expect(renamed.kind).toBe(DOCUMENT_KINDS.byKey.Outline);
        expect(renamed.description).toBe("desc 1");
        expect(renamed.contentMarkdown).toBe("body 1");
        expect(renamed.isDefaultDaily).toBe(true);

        // Switching second to default daily clears first's flag.
        const promoted = await updateDocumentTemplateOp(repoCtx, wsId, second.id, {
          isDefaultDaily: true,
          description: "promoted",
          contentMarkdown: "new body",
        });
        expect(promoted.isDefaultDaily).toBe(true);
        expect(promoted.description).toBe("promoted");
        expect(promoted.contentMarkdown).toBe("new body");
        expect((await getDocumentTemplateByIdOp(repoCtx, wsId, first.id))?.isDefaultDaily).toBe(false);

        // Changing kind to article with isDefaultDaily=true does NOT clear second's outline default.
        const converted = await updateDocumentTemplateOp(repoCtx, wsId, first.id, {
          kind: DOCUMENT_KINDS.byKey.Article,
          isDefaultDaily: true,
        });
        expect(converted.kind).toBe(DOCUMENT_KINDS.byKey.Article);
        expect((await getDocumentTemplateByIdOp(repoCtx, wsId, second.id))?.isDefaultDaily).toBe(true);

        // Delete removes row and writes del changelog entry.
        await deleteDocumentTemplateOp(repoCtx, wsId, converted.id);
        expect(await getDocumentTemplateByIdOp(repoCtx, wsId, converted.id)).toBeNull();

        const logs = env.db
          .select()
          .from(syncChangelog)
          .where(
            and(
              eq(syncChangelog.workspaceId, wsId),
              eq(syncChangelog.entityType, "document_template"),
              eq(syncChangelog.entityId, converted.id),
            ),
          )
          .all();
        expect(logs.at(-1)?.op).toBe("del");
        expect(logs.at(-1)?.scopeRootType).toBe("workspace");
        expect(logs.at(-1)?.scopeRootId).toBe(wsId);
      },
    );
  });
});
