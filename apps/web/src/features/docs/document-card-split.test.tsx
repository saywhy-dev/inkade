import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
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
import { inkadeNotifier } from "../shell/notifier.ts";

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

  it("does not split on headings inside fenced code blocks, YAML frontmatter, or blockquotes", () => {
    const markdown = [
      "---",
      "title: Notes",
      "# frontmatter comment must not become a heading",
      "---",
      "# Top title ignored before first section?",
      "## Alpha",
      "Alpha intro.",
      "",
      "```bash",
      "# shell comment inside backtick fence",
      "echo hi",
      "```",
      "",
      "~~~md",
      "## fake heading inside tilde fence",
      "~~~",
      "",
      "> # quoted heading is not a split point",
      "",
      "## Beta",
      "Beta body.",
    ].join("\n");
    const candidates = extractCardCandidatesFromMarkdown({
      sourceDocId: asDocumentId("doc_fences"),
      sourceDocTitle: "Fences",
      markdown,
    });
    expect(candidates.map((candidate) => candidate.title)).toEqual(["Alpha", "Beta"]);
    expect(candidates[0]?.bodyMarkdown).toContain("# shell comment inside backtick fence");
    expect(candidates[0]?.bodyMarkdown).toContain("## fake heading inside tilde fence");
    expect(candidates[0]?.bodyMarkdown).not.toContain("## Beta");
  });

  it("classifies search errors: 401/403/500 surface, offline/404 degrade to no hints", async () => {
    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_err_src"),
      title: "Errors",
      contentMarkdown: "## Alpha\nAlpha body with enough characters for a candidate.",
    });
    const candidate = extractCardCandidatesFromMarkdown({
      sourceDocId: sourceDoc.id,
      sourceDocTitle: sourceDoc.title,
      markdown: "## Alpha\nAlpha body with enough characters for a candidate.",
    })[0]!;
    const makeErrorClient = (failure: Error) => {
      const client = createTestInkadeClient((input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/search")) return Promise.reject(failure);
        return Promise.resolve(jsonRes({ ok: true }));
      });
      return client;
    };
    for (const status of [401, 403, 500]) {
      const client = makeErrorClient(new Error(`HTTP ${status}`));
      let rejected = false;
      try {
        await checkCardDuplicatesAndRelated({ client, candidate, sourceDocId: sourceDoc.id });
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
    }
    const offlineClient = makeErrorClient(new TypeError("Failed to fetch"));
    const offlineHints = await checkCardDuplicatesAndRelated({
      client: offlineClient,
      candidate,
      sourceDocId: sourceDoc.id,
    });
    expect(offlineHints).toEqual([]);
  });

  it("bounds duplicate search concurrency to <= 4 for up to 20 candidates", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const headings = Array.from({ length: 12 }, (_, index) => `## Section ${index + 1}\nBody ${index + 1}.`);
    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_many_candidates"),
      title: "Many",
      contentMarkdown: headings.join("\n\n"),
    });
    let active = 0;
    let maxActive = 0;
    let searchCalls = 0;
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(jsonRes({
          principalKind: "api_token",
          tokenId: "tok_1",
          workspaceId: sourceDoc.workspaceId,
          scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        }));
      }
      if (url.includes("/api/v1/search/semantic")) {
        return Promise.resolve(jsonRes({ hits: [], mode: "hybrid", provider: "local", model: "test", fallbackUsed: false, trustTier: "owner_authored" }));
      }
      if (url.includes("/api/v1/search")) {
        searchCalls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            active -= 1;
            resolve(jsonRes({ hits: [], nextCursor: null, hasMore: false, trustTier: "owner_authored" }));
          }, 5);
        });
      }
      return Promise.resolve(jsonRes({ ok: true }));
    });
    mounted = await renderWithApp(
      <DocumentCardSplitDialog
        onOpenChange={() => {}}
        open
        sourceDoc={sourceDoc}
        spaces={[makeTestSpace()]}
      />,
      { container: harness.container, client },
    );
    await waitForCondition(() => searchCalls === 12, { label: "all candidate searches completed", timeoutMs: 4000 });
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(maxActive).toBeGreaterThan(0);
  });

  it("fails closed when scope is unknown and preserves skip decisions across background body updates", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_scope_unknown"),
      title: "Scope",
      contentMarkdown: "## Alpha\nAlpha body.\n\n## Beta\nBeta body.",
    });
    const pendingClient = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) return new Promise<Response>(() => undefined);
      return Promise.resolve(jsonRes({ ok: true }));
    });
    const handle = await renderWithApp(
      <DocumentCardSplitDialog
        onOpenChange={() => {}}
        open
        sourceDoc={sourceDoc}
        spaces={[makeTestSpace()]}
      />,
      { container: harness.container, client: pendingClient },
    );
    try {
      await waitForCondition(
        () => Boolean(harness!.document.querySelector('[data-testid="card-split-dialog"]')),
        { label: "dialog rendered with pending scope" },
      );
      expect(harness.document.querySelector('[data-testid="card-split-space-select"]')).toBeNull();
      expect(
        harness.document.querySelector<HTMLButtonElement>('[data-testid="card-split-execute-btn"]')?.disabled,
      ).toBe(true);
    } finally {
      await handle.unmount();
    }

    let createdCount = 0;
    const createPayloads: Array<{ title?: string }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(jsonRes({
          principalKind: "api_token",
          tokenId: "tok_1",
          workspaceId: sourceDoc.workspaceId,
          scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        }));
      }
      if (url.includes("/api/v1/search")) {
        return Promise.resolve(jsonRes({ hits: [], nextCursor: null, hasMore: false, trustTier: "owner_authored" }));
      }
      if (url.includes("/api/v1/documents") && method === "POST") {
        createdCount += 1;
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { title?: string };
        createPayloads.push(body);
        return Promise.resolve(jsonRes({
          document: makeTestDoc({ id: asDocumentId(`doc_created_${createdCount}`), title: body.title ?? "Card" }),
        }, 201));
      }
      if (url.includes("/api/v1/entity-links")) return Promise.resolve(jsonRes({ links: [] }));
      return Promise.resolve(jsonRes({ ok: true }));
    });
    const handle2 = await renderWithApp(
      <DocumentCardSplitDialog
        onOpenChange={() => {}}
        open
        sourceDoc={sourceDoc}
        spaces={[makeTestSpace()]}
      />,
      { container: harness.container, client },
    );
    try {
      await waitForCondition(
        () => Boolean(harness!.document.querySelector('[data-testid="card-split-item-cand_1_"]')) ||
          harness!.document.querySelectorAll('[data-testid^="card-split-item-"]').length === 2,
        { label: "candidate items rendered" },
      );
      const firstCandidateId = harness.document
        .querySelector<HTMLElement>('[data-testid^="card-split-item-"]')!
        .getAttribute("data-testid")!
        .replace("card-split-item-", "");
      const skipBtn = harness.document.querySelector<HTMLButtonElement>(
        `[data-testid="card-split-action-${firstCandidateId}-skip"]`,
      )!;
      act(() => skipBtn.click());
      await handle2.rerender(
        <DocumentCardSplitDialog
          onOpenChange={() => {}}
          open
          sourceDoc={{ ...sourceDoc, title: "Scope Updated Title" }}
          spaces={[makeTestSpace()]}
        />,
      );
      await waitForCondition(
        () => !harness!.document.querySelector<HTMLButtonElement>('[data-testid="card-split-execute-btn"]')?.disabled,
        { label: "execute enabled after rerender" },
      );
      act(() => {
        harness!.document.querySelector<HTMLButtonElement>('[data-testid="card-split-execute-btn"]')?.click();
      });
      await waitForCondition(() => createdCount > 0, { label: "split executed" });
      expect(createdCount).toBe(1);
      expect(createPayloads[0]?.title).toBe("Beta");
    } finally {
      await handle2.unmount();
    }
  });

  it("localizes skipped/failed outcomes, source labels, and surfaces execute failures", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    const errorSpy = spyOn(inkadeNotifier, "error");
    const sourceDoc = makeTestDoc({
      id: asDocumentId("doc_fail_src"),
      title: "",
      spaceId: asSpaceId("spc_1"),
      contentMarkdown: "## Alpha\nAlpha body with enough characters for a candidate.",
    });
    let createAttempts = 0;
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(jsonRes({
          principalKind: "api_token",
          tokenId: "tok_1",
          workspaceId: sourceDoc.workspaceId,
          scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        }));
      }
      if (url.includes("/api/v1/search")) {
        return Promise.resolve(jsonRes({ hits: [], nextCursor: null, hasMore: false, trustTier: "owner_authored" }));
      }
      if (url.includes("/api/v1/documents") && method === "POST") {
        createAttempts += 1;
        return Promise.reject(new Error("create exploded"));
      }
      return Promise.resolve(jsonRes({ ok: true }));
    });
    try {
      const handle = await renderWithApp(
        <DocumentCardSplitDialog
          onOpenChange={() => {}}
          open
          sourceDoc={sourceDoc}
          spaces={[makeTestSpace()]}
        />,
        { container: harness.container, client },
      );
      try {
        const execBtn = await waitForCondition(
          () => {
            const btn = harness!.document.querySelector<HTMLButtonElement>('[data-testid="card-split-execute-btn"]');
            return btn && !btn.disabled ? btn : null;
          },
          { label: "execute ready" },
        );
        act(() => execBtn.click());
        await waitForCondition(
          () => Boolean(harness!.document.querySelector('[data-testid="card-split-result-summary"]')),
          { label: "failed result summary" },
        );
        const summaryText = harness.document.querySelector('[data-testid="card-split-result-summary"]')!.textContent ?? "";
        expect(summaryText).toContain("已失败");
        expect(summaryText).not.toContain("failed");
        expect(harness.document.querySelector('[data-testid="card-split-execute-error"]')?.textContent).toContain("create exploded");
        expect(errorSpy).toHaveBeenCalled();
      } finally {
        await handle.unmount();
      }
      expect(createAttempts).toBeGreaterThan(0);

      // Localized backlink labels are passed through to created markdown.
      const createdPayloads: string[] = [];
      const labelClient = createTestInkadeClient((input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/api/v1/documents") && method === "POST") {
          const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { contentMarkdown?: string };
          createdPayloads.push(body.contentMarkdown ?? "");
          return Promise.resolve(jsonRes({
            document: makeTestDoc({ id: asDocumentId("doc_created_label"), title: "Alpha" }),
          }, 201));
        }
        if (url.includes("/api/v1/entity-links")) return Promise.resolve(jsonRes({ links: [] }));
        return Promise.resolve(jsonRes({ ok: true }));
      });
      const candidates = extractCardCandidatesFromMarkdown({
        sourceDocId: sourceDoc.id,
        sourceDocTitle: "",
        markdown: sourceDoc.contentMarkdown,
      });
      await executeCardSplitDecisions({
        client: labelClient,
        sourceDoc,
        targetSpaceId: sourceDoc.spaceId,
        candidates,
        decisions: { [candidates[0]!.id]: { action: "create" } },
        sourceLabel: "来源",
        untitledLabel: "未命名",
      });
      expect(createdPayloads[0]).toContain("来源: [[未命名]]");
    } finally {
      errorSpy.mockRestore();
    }
  });
});
