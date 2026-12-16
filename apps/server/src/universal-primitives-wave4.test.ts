import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { cleanupAllTestServers, expectInkadeError, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("Universal Primitives Wave 4 (G5B on-demand rollbackable library health audit)", () => {
  test("scans duplicates, broken wikilinks, and >=5-doc topic clusters, applies fixes with unified batchId, and rolls back cleanly", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-wave4-g5b-" });
    const sdk = createInkadeClient({ baseUrl });
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    // 1. Seed duplicate clips sharing a normalized sourceUrl (with utm noise)
    const dupA = await sdk.documents.create({
      spaceId,
      kind: "clip",
      title: "Local-First Sync Patterns",
      sourceUrl: "https://example.org/local-first/?utm_source=hn",
      contentMarkdown: "# Local-First Sync Patterns\n\nPrimary copy with detailed analysis.",
      tags: ["local-first"],
    });
    const dupB = await sdk.documents.create({
      spaceId,
      kind: "clip",
      title: "Local-First Sync Patterns (Mirror)",
      sourceUrl: "https://example.org/local-first",
      contentMarkdown: "Secondary copy notes about CRDT convergence.",
      tags: ["crdt"],
    });

    // 2. Seed a note with an unresolved wikilink
    const brokenDoc = await sdk.documents.create({
      spaceId,
      kind: "article",
      title: "Draft Architecture Spec",
      contentMarkdown: "References [[NonExistentTargetSpec]] for storage layout.",
      tags: ["architecture"],
    });

    // 3. Seed 5 notes sharing tag "sqlite" to trigger topic_cluster_toc
    const clusterIds = [];
    for (let i = 1; i <= 5; i += 1) {
      const created = await sdk.documents.create({
        spaceId,
        kind: "article",
        title: `SQLite Deep Dive Part ${i}`,
        contentMarkdown: `# Part ${i}\n\nNotes on WAL mode and FTS5 (#sqlite).`,
        tags: ["sqlite"],
      });
      clusterIds.push(created.id);
    }

    const scan = await sdk.maintenance.scanHealth({ spaceId });
    expect(scan.counts.duplicate_docs).toBeGreaterThanOrEqual(1);
    expect(scan.counts.broken_links_or_stale).toBeGreaterThanOrEqual(1);
    expect(scan.counts.topic_cluster_toc).toBeGreaterThanOrEqual(1);

    const dupFinding = scan.findings.find(
      (f) => f.kind === "duplicate_docs" && f.documents.some((d) => d.id === dupA.id),
    );
    expect(dupFinding).toBeDefined();
    const dupDocIds = dupFinding!.documents.map((d) => d.id);
    expect(dupDocIds).toContain(dupA.id);
    expect(dupDocIds).toContain(dupB.id);

    // Apply merge_duplicates and verify atomic rollback restores both docs
    const mergeRes = await sdk.maintenance.applyHealthAction({
      action: "merge_duplicates",
      spaceId,
      documentIds: [dupA.id, dupB.id],
      primaryDocumentId: dupA.id,
    });
    expect(mergeRes.batchId).toMatch(/^bat_/);
    expect(mergeRes.affectedDocumentIds).toContain(dupA.id);
    expect(mergeRes.affectedDocumentIds).toContain(dupB.id);
    const mergeAuditLogs = await instance.kernel.syncAudit.listAuditLogsByBatch(
      DEFAULT_WORKSPACE_ID,
      mergeRes.batchId,
    );
    expect(mergeAuditLogs.length).toBeGreaterThanOrEqual(2);

    const mergedPrimary = await sdk.documents.get(dupA.id);
    expect(mergedPrimary.contentMarkdown).toContain("CRDT convergence");
    const mergedSecondary = await sdk.documents.get(dupB.id);
    expect(mergedSecondary.triage?.archived).toBe(true);
    expect(mergedSecondary.contentMarkdown).toContain(`[[${dupA.title}]]`);

    const rollbackMerge = await sdk.auditLogs.rollbackBatch(mergeRes.batchId);
    expect(rollbackMerge.rolledBackCount).toBe(2);
    const restoredPrimary = await sdk.documents.get(dupA.id);
    expect(restoredPrimary.contentMarkdown).toBe(
      "# Local-First Sync Patterns\n\nPrimary copy with detailed analysis.",
    );
    const restoredSecondary = await sdk.documents.get(dupB.id);
    expect(restoredSecondary.contentMarkdown).toBe("Secondary copy notes about CRDT convergence.");

    // Apply create_topic_toc and verify rollback purges the created TOC note
    const tocRes = await sdk.maintenance.applyHealthAction({
      action: "create_topic_toc",
      spaceId,
      documentIds: clusterIds,
      tocTitle: "sqlite TOC",
      tag: "sqlite",
    });
    expect(tocRes.batchId).toMatch(/^bat_/);
    expect(tocRes.createdDocumentId).toMatch(/^doc_/);
    const tocDoc = await sdk.documents.get(tocRes.createdDocumentId!);
    expect(tocDoc.contentMarkdown).toContain("[[SQLite Deep Dive Part 1]]");

    const rollbackToc = await sdk.auditLogs.rollbackBatch(tocRes.batchId);
    expect(rollbackToc.rolledBackCount).toBe(1);
    expect(rollbackToc.deletedDocumentIds).toContain(tocRes.createdDocumentId);

    await expectInkadeError(sdk.documents.get(tocRes.createdDocumentId!), {
      status: 404,
      code: "NOT_FOUND",
    });

    // Apply archive_stale on broken-link doc and roll back
    const archiveRes = await sdk.maintenance.applyHealthAction({
      action: "archive_stale",
      spaceId,
      documentIds: [brokenDoc.id],
    });
    const archivedDoc = await sdk.documents.get(brokenDoc.id);
    expect(archivedDoc.triage?.archived).toBe(true);

    const rollbackArchive = await sdk.auditLogs.rollbackBatch(archiveRes.batchId);
    expect(rollbackArchive.rolledBackCount).toBe(1);
    const restoredBroken = await sdk.documents.get(brokenDoc.id);
    expect(restoredBroken.contentMarkdown).toBe(
      "References [[NonExistentTargetSpec]] for storage layout.",
    );

    // Read-only token must fail closed on applyHealthAction
    const readTokenRes = await sdk.tokens.create({
      name: "wave4-readonly",
      scope: { permission: "read", spaceIds: [spaceId] },
    });
    const readSdk = createInkadeClient({ baseUrl, token: readTokenRes.rawToken });

    // Read-only token may scan its own authorized space
    const readScan = await readSdk.maintenance.scanHealth({ spaceId });
    expect(readScan.scannedDocumentCount).toBeGreaterThan(0);

    // But cannot mutate via applyHealthAction
    await expectInkadeError(
      readSdk.maintenance.applyHealthAction({
        action: "archive_stale",
        spaceId,
        documentIds: [brokenDoc.id],
      }),
      { status: 403, code: "FORBIDDEN" },
    );
  });
});
