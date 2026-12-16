import { describe, expect, test } from "bun:test";
import { asSpaceId, asUserId, asWorkspaceId, type ParsedMarkdownDocument } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { workspaces } from "../../schema/sqlite.ts";

async function setupVersionEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  const ts = "2026-04-12T00:00:00.000Z";
  const wsId = asWorkspaceId("ws_doc_version_test");
  db.insert(workspaces)
    .values({
      id: wsId,
      slug: "doc-version-test",
      name: "Doc Version Test",
      ownerUserId: asUserId("usr_owner"),
      createdAt: ts,
      updatedAt: ts,
    })
    .run();

  const spaceRepo = kernel.workspaceAuth;
  const research = await spaceRepo.createSpace(
    wsId,
    { slug: "research", name: "Research" },
    { id: asSpaceId("spc_research") },
  );

  return {
    sqlite,
    wsId,
    researchSpaceId: research.id,
    documentRepo: kernel.proseTree,
    revisionRepo: kernel.proseTree,
  };
}

describe("document version monotonicity", () => {
  test("metadata-only updates advance version without creating a markdown revision", async () => {
    const env = await setupVersionEnv();
    try {
      const created = await env.documentRepo.createDocument(env.wsId, {
        spaceId: env.researchSpaceId,
        kind: "article",
        title: "Version baseline",
        contentMarkdown: "# Version baseline\n\nBody.",
      });
      expect(created.version).toBe(1);

      const revisionsBefore = await env.revisionRepo.listRevisions(created.id);

      const retitled = await env.documentRepo.updateDocument(
        env.wsId,
        created.id,
        { title: "Version baseline renamed", expectedVersion: created.version },
        { actorType: "human" },
      );
      expect(retitled.title).toBe("Version baseline renamed");
      expect(retitled.version).toBe(created.version + 1);
      expect(await env.revisionRepo.listRevisions(created.id)).toHaveLength(
        revisionsBefore.length,
      );

      const pinned = await env.documentRepo.updateDocument(
        env.wsId,
        created.id,
        { pinned: true, expectedVersion: retitled.version },
        { actorType: "human" },
      );
      expect(pinned.pinned).toBe(true);
      expect(pinned.version).toBe(retitled.version + 1);

      const noop = await env.documentRepo.updateDocument(
        env.wsId,
        created.id,
        { title: pinned.title, expectedVersion: pinned.version },
        { actorType: "human" },
      );
      expect(noop.version).toBe(pinned.version);

      // A stale expectedVersion must now be rejected even for title-only patches.
      let conflict = false;
      try {
        await env.documentRepo.updateDocument(
          env.wsId,
          created.id,
          { title: "stale overwrite", expectedVersion: created.version },
          { actorType: "human" },
        );
      } catch (error) {
        conflict =
          error instanceof Error && "code" in error && error.code === "VERSION_CONFLICT";
      }
      expect(conflict).toBe(true);
    } finally {
      env.sqlite.close();
    }
  });

  test("markdown updates still record exactly one revision per accepted version", async () => {
    const env = await setupVersionEnv();
    try {
      const created = await env.documentRepo.createDocument(env.wsId, {
        spaceId: env.researchSpaceId,
        kind: "article",
        title: "Markdown revisions",
        contentMarkdown: "# Markdown revisions\n\nFirst.",
      });
      const revisionsBefore = await env.revisionRepo.listRevisions(created.id);

      const updated = await env.documentRepo.updateDocument(
        env.wsId,
        created.id,
        { contentMarkdown: "# Markdown revisions\n\nSecond.", expectedVersion: created.version },
        { actorType: "human" },
      );
      expect(updated.version).toBe(created.version + 1);

      const revisionsAfter = await env.revisionRepo.listRevisions(created.id);
      expect(revisionsAfter.length).toBe(revisionsBefore.length + 1);
      expect(revisionsAfter[0]?.version).toBe(updated.version);
    } finally {
      env.sqlite.close();
    }
  });

  test("reuses a caller-parsed ParsedDocument on create and update without re-parsing", async () => {
    const env = await setupVersionEnv();
    try {
      // Sentinel values are impossible to produce from the markdown below, so observing them in
      // the persisted row proves the store consumed the supplied parse instead of parsing again.
      const sentinel: ParsedMarkdownDocument = {
        plainText: "SENTINEL_PLAIN_TEXT",
        excerpt: "SENTINEL_EXCERPT",
        inlineTags: ["sentinel-inline-tag"],
        wikilinks: [],
        sections: [],
      };
      const created = await env.documentRepo.createDocument(
        env.wsId,
        {
          spaceId: env.researchSpaceId,
          kind: "article",
          title: "Single parse create",
          contentMarkdown: "# Real heading\n\nReal body text that a fresh parse would keep.",
        },
        { parsedDocument: sentinel },
      );
      expect(created.contentText).toBe(sentinel.plainText);
      expect(created.excerpt).toBe(sentinel.excerpt);
      expect(created.tags).toContain("sentinel-inline-tag");

      const updateSentinel: ParsedMarkdownDocument = {
        plainText: "UPDATED_SENTINEL_PLAIN_TEXT",
        excerpt: "UPDATED_SENTINEL_EXCERPT",
        inlineTags: [],
        wikilinks: [],
        sections: [],
      };
      const updated = await env.documentRepo.updateDocument(
        env.wsId,
        created.id,
        { contentMarkdown: "# Replaced heading\n\nReplaced body text." },
        { parsedDocument: updateSentinel },
      );
      expect(updated.contentText).toBe(updateSentinel.plainText);
      expect(updated.excerpt).toBe(updateSentinel.excerpt);
      expect(updated.contentMarkdown).toBe("# Replaced heading\n\nReplaced body text.");
    } finally {
      env.sqlite.close();
    }
  });
});
