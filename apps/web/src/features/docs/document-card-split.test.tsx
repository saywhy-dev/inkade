import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asLinkId, asSpaceId, type DocumentRecord } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import {
  buildCardSplitMergeMarker,
  checkCardDuplicatesAndRelated,
  executeCardSplitDecisions,
  extractCardCandidatesFromMarkdown,
} from "./document-card-split.ts";
import { DocumentCardSplitDialog } from "./DocumentCardSplitDialog.tsx";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function readHeader(init: RequestInit | undefined, name: string): string | undefined {
  if (!init?.headers) return undefined;
  return new Headers(init.headers).get(name) ?? undefined;
}

describe("document-card-split (R8)", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("extracts candidates locally without mutating source and produces deterministic idempotencyKeys", () => {
    const sourceMarkdown = [
      "## Architecture",
      "Deep modules keep interfaces small and implementations clear.",
      "",
      "## Sync Protocol",
      "Push before pull with bounded pagination guarantees.",
    ].join("\n");
    const sourceId = asDocumentId("doc_src_split");
    const runA = extractCardCandidatesFromMarkdown({
      sourceDocId: sourceId,
      sourceDocTitle: "System Notes",
      markdown: sourceMarkdown,
    });
    const runB = extractCardCandidatesFromMarkdown({
      sourceDocId: sourceId,
      sourceDocTitle: "System Notes",
      markdown: sourceMarkdown,
    });
    expect(runA).toHaveLength(2);
    expect(runA[0]?.title).toBe("Architecture");
    expect(runA[0]?.idempotencyKey).toBe(runB[0]?.idempotencyKey);
    expect(runA[1]?.title).toBe("Sync Protocol");
  });

  it("executes skip, create (idempotent + backlink), merge (marker dedupe + backlink) without rewriting source", async () => {
    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_src_1"),
      title: "Long Research Note",
      spaceId: asSpaceId("spc_1"),
      contentMarkdown: "## Alpha\nAlpha body.\n\n## Beta\nBeta body.\n\n## Gamma\nGamma body.",
    });
    const candidates = extractCardCandidatesFromMarkdown({
      sourceDocId: sourceDoc.id,
      sourceDocTitle: sourceDoc.title,
      markdown: sourceDoc.contentMarkdown,
    });
    const [alpha, beta, gamma] = candidates;
    if (!alpha || !beta || !gamma) throw new Error("expected 3 candidates");

    const createCalls: Array<{ title: string; idempotencyKey?: string | undefined; contentMarkdown?: string | undefined }> = [];
    const updateCalls: Array<{ url: string; contentMarkdown?: string | undefined; expectedVersion?: number | undefined }> = [];
    const linkCalls: Array<{ srcId: string; dstId: string; idempotencyKey?: string | undefined }> = [];
    const existingTargetId = asDocumentId("doc_existing_beta");
    let targetDoc: DocumentRecord = makeTestDoc({
      id: existingTargetId,
      title: "Beta",
      version: 5,
      contentMarkdown: "# Beta\n\nExisting notes.",
    });

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      if (url.includes("/api/v1/documents") && method === "POST") {
        const body = JSON.parse(rawBody) as { title: string; contentMarkdown?: string };
        createCalls.push({
          title: body.title,
          idempotencyKey: readHeader(init, "Idempotency-Key"),
          contentMarkdown: body.contentMarkdown,
        });
        return Promise.resolve(jsonRes({
          document: makeTestDoc({
            id: asDocumentId("doc_created_alpha"),
            title: body.title,
            contentMarkdown: body.contentMarkdown ?? "",
          }),
        }, 201));
      }
      if (url.includes(`/api/v1/documents/${existingTargetId}`) && method === "GET") {
        return Promise.resolve(jsonRes({ document: targetDoc }));
      }
      if (url.includes(`/api/v1/documents/${existingTargetId}`) && (method === "PATCH" || method === "PUT")) {
        const body = JSON.parse(rawBody) as { contentMarkdown?: string; expectedVersion?: number };
        updateCalls.push({
          url,
          contentMarkdown: body.contentMarkdown,
          expectedVersion: body.expectedVersion,
        });
        targetDoc = {
          ...targetDoc,
          version: targetDoc.version + 1,
          contentMarkdown: body.contentMarkdown ?? targetDoc.contentMarkdown,
        };
        return Promise.resolve(jsonRes({ document: targetDoc }));
      }
      if (url.includes("/api/v1/entity-links") && method === "GET") {
        return Promise.resolve(jsonRes({ links: [] }));
      }
      if (url.includes("/api/v1/entity-links") && method === "POST") {
        const body = JSON.parse(rawBody) as {
          srcType: "document";
          srcId: string;
          dstType: "document";
          dstId: string;
          relationKind: "derived_from";
        };
        linkCalls.push({
          srcId: body.srcId,
          dstId: body.dstId,
          idempotencyKey: readHeader(init, "Idempotency-Key"),
        });
        return Promise.resolve(jsonRes({
          link: {
            id: asLinkId(`lnk_${linkCalls.length}`),
            workspaceId: sourceDoc.workspaceId,
            srcType: body.srcType,
            srcId: body.srcId,
            dstType: body.dstType,
            dstId: body.dstId,
            relationKind: body.relationKind,
            label: null,
            resolved: true,
            createdAt: sourceDoc.createdAt,
            updatedAt: sourceDoc.updatedAt,
          },
        }, 201));
      }
      return Promise.resolve(jsonRes({ ok: true }));
    });

    const decisions = {
      [alpha.id]: { action: "create" as const },
      [beta.id]: { action: "merge" as const, targetDocumentId: existingTargetId },
      [gamma.id]: { action: "skip" as const },
    };

    const summary = await executeCardSplitDecisions({
      client,
      sourceDoc,
      targetSpaceId: sourceDoc.spaceId,
      candidates,
      decisions,
    });
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ status: "created" }),
      expect.objectContaining({ status: "merged" }),
      expect.objectContaining({ status: "skipped" }),
    ]);
    expect(summary.createdCount).toBe(1);
    expect(summary.mergedCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(summary.failedCount).toBe(0);
    expect(createCalls[0]?.idempotencyKey).toBe(alpha.idempotencyKey);
    expect(createCalls[0]?.contentMarkdown).toContain("[[Long Research Note]]");
    expect(updateCalls[0]?.expectedVersion).toBe(5);
    expect(updateCalls[0]?.contentMarkdown).toContain(buildCardSplitMergeMarker(sourceDoc.id, beta.fingerprint));
    expect(linkCalls).toHaveLength(2);
    expect(linkCalls[0]?.idempotencyKey).toBe(`link:${alpha.idempotencyKey}`);

    // Re-running merge detects marker and skips duplicate append.
    const rerun = await executeCardSplitDecisions({
      client,
      sourceDoc,
      targetSpaceId: sourceDoc.spaceId,
      candidates: [beta],
      decisions: { [beta.id]: { action: "merge", targetDocumentId: existingTargetId } },
    });
    expect(rerun.outcomes[0]?.status).toBe("already_merged");
    expect(updateCalls).toHaveLength(1);
  });

  it("checks FTS5 first, overlays semantic hits optionally, and renders duplicate badge in dialog", async () => {
    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_dlg_src"),
      title: "Dialog Source",
      contentMarkdown: "## Alpha Topic\nContent for alpha.\n\n## Beta Topic\nContent for beta.",
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/search/semantic")) {
        return Promise.resolve(jsonRes({
          hits: [
            {
              entityType: "document",
              entityId: asDocumentId("doc_rel_1"),
              title: "Semantic Related Note",
              snippet: "related context",
              tags: [],
              score: 0.72,
              matchSource: "semantic",
              spaceId: sourceDoc.spaceId,
              trustTier: "owner_authored",
              updatedAt: sourceDoc.updatedAt,
            },
          ],
          mode: "hybrid",
          provider: "local",
          model: "test",
          fallbackUsed: false,
          trustTier: "owner_authored",
        }));
      }
      if (url.includes("/api/v1/search")) {
        const parsedUrl = new URL(url);
        const q = parsedUrl.searchParams.get("q") ?? "";
        return Promise.resolve(jsonRes({
          hits: [
            {
              entityType: "document",
              entityId: asDocumentId("doc_dup_1"),
              documentId: asDocumentId("doc_dup_1"),
              nodeId: null,
              title: q,
              snippet: "exact match",
              tags: [],
              score: 1,
              spaceId: sourceDoc.spaceId,
              trustTier: "owner_authored",
              updatedAt: sourceDoc.updatedAt,
            },
          ],
          nextCursor: null,
          hasMore: false,
          trustTier: "owner_authored",
        }));
      }
      return Promise.resolve(jsonRes({ ok: true }));
    });

    const candidates = extractCardCandidatesFromMarkdown({
      sourceDocId: sourceDoc.id,
      sourceDocTitle: sourceDoc.title,
      markdown: sourceDoc.contentMarkdown,
    });
    const hints = await checkCardDuplicatesAndRelated({
      client,
      candidate: candidates[0]!,
      sourceDocId: sourceDoc.id,
    });
    expect(hints).toHaveLength(2);
    expect(hints[0]?.source).toBe("fts");
    expect(hints[0]?.isDuplicate).toBe(true);
    expect(hints[1]?.source).toBe("semantic");

    harness = installWebDomHarness({ locale: "en-US" });
    mounted = await renderWithApp(
      <DocumentCardSplitDialog
        onOpenChange={() => {}}
        open
        sourceDoc={sourceDoc}
        spaces={[makeTestSpace()]}
      />,
      { container: harness.container, client },
    );

    await waitForCondition(
      () => Boolean(harness!.document.querySelector(`[data-testid="card-split-dup-badge-${candidates[0]!.id}"]`)),
      { label: "duplicate badge rendered" },
    );
    const dialog = harness.document.querySelector('[data-testid="card-split-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Possible duplicate (1)");
    act(() => {
      expect(sourceDoc.contentMarkdown).toContain("## Alpha Topic");
    });
  });

  it("assigns distinct idempotencyKeys to identical sections, escapes ]] in backlink title, prevents same-tick double execute, and filters readonly spaces", async () => {
    const sourceId = asDocumentId("doc_src_dup_escape");
    const duplicateCandidates = extractCardCandidatesFromMarkdown({
      sourceDocId: sourceId,
      sourceDocTitle: "Bracket [Title]] End",
      markdown: "## Same\nSame body content.\n\n## Same\nSame body content.",
    });
    expect(duplicateCandidates).toHaveLength(2);
    expect(duplicateCandidates[0]?.idempotencyKey).not.toBe(
      duplicateCandidates[1]?.idempotencyKey,
    );

    const writableSpace = makeTestSpace({ id: asSpaceId("spc_write"), name: "Writable Space" });
    const readonlySpace = makeTestSpace({ id: asSpaceId("spc_ro"), name: "Restricted Space" });
    const sourceDoc = makeTestDoc({
      id: sourceId,
      title: "Bracket [Title]] End",
      spaceId: readonlySpace.id,
      contentMarkdown: "## Same\nSame body content.\n\n## Same\nSame body content.",
    });

    const createdBodies: Array<{
      spaceId?: string | undefined;
      contentMarkdown?: string | undefined;
      idempotencyKey?: string | undefined;
    }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(jsonRes({
          workspaceId: sourceDoc.workspaceId,
          principalKind: "api_token",
          tokenId: "tok_1",
          scope: {
            permission: "write",
            spaceIds: [writableSpace.id],
            includeDescendants: false,
            denyHardDelete: false,
          },
        }));
      }
      if (url.includes("/api/v1/search")) {
        return Promise.resolve(jsonRes({ hits: [], nextCursor: null, hasMore: false, trustTier: "owner_authored" }));
      }
      if (url.includes("/api/v1/documents") && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          spaceId?: string;
          contentMarkdown?: string;
        };
        createdBodies.push({
          spaceId: body.spaceId,
          contentMarkdown: body.contentMarkdown,
          idempotencyKey: readHeader(init, "Idempotency-Key"),
        });
        return Promise.resolve(jsonRes({
          document: makeTestDoc({
            id: asDocumentId(`doc_created_${createdBodies.length}`),
            title: "Same",
            spaceId: writableSpace.id,
            contentMarkdown: body.contentMarkdown ?? "",
          }),
        }, 201));
      }
      if (url.includes("/api/v1/entity-links") && method === "GET") {
        return Promise.resolve(jsonRes({ links: [] }));
      }
      if (url.includes("/api/v1/entity-links") && method === "POST") {
        return Promise.resolve(jsonRes({
          link: {
            id: asLinkId(`lnk_${createdBodies.length}`),
            workspaceId: sourceDoc.workspaceId,
            srcType: "document",
            srcId: asDocumentId(`doc_created_${createdBodies.length}`),
            dstType: "document",
            dstId: sourceDoc.id,
            relationKind: "derived_from",
            label: null,
            resolved: true,
            createdAt: sourceDoc.createdAt,
            updatedAt: sourceDoc.updatedAt,
          },
        }, 201));
      }
      return Promise.resolve(jsonRes({ ok: true }));
    });

    harness = installWebDomHarness({ locale: "en-US" });
    mounted = await renderWithApp(
      <DocumentCardSplitDialog
        onOpenChange={() => {}}
        open
        sourceDoc={sourceDoc}
        spaces={[readonlySpace, writableSpace]}
      />,
      { container: harness.container, client },
    );

    await waitForCondition(
      () =>
        harness!.document
          .querySelector('[data-testid="card-split-space-select"]')
          ?.textContent?.includes("Writable Space") ?? false,
      { label: "target space narrowed to writable space" },
    );

    const execBtn = harness.document.querySelector<HTMLButtonElement>(
      '[data-testid="card-split-execute-btn"]',
    );
    expect(execBtn).not.toBeNull();
    // Same-tick double click must execute only once via synchronous executingRef lock.
    await act(async () => {
      execBtn?.click();
      execBtn?.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => Boolean(harness!.document.querySelector('[data-testid="card-split-result-summary"]')),
      { label: "split result summary rendered" },
    );

    expect(createdBodies).toHaveLength(2);
    expect(createdBodies[0]?.idempotencyKey).not.toBe(createdBodies[1]?.idempotencyKey);
    expect(createdBodies[0]?.spaceId).toBe(writableSpace.id);
    expect(createdBodies[0]?.contentMarkdown).toContain("[[Bracket \\[Title\\]\\] End]]");
  });
});
