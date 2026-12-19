import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asRevisionId,
  asShareLinkId,
  type DocumentRecord,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { DocumentDetailView } from "./DocumentDetailView.tsx";
import { DocumentInspectorPanel } from "./DocumentInspectorPanel.tsx";

interface SecondaryHttpLog {
  revisions: number;
  templates: number;
  shareLinks: number;
  bridgeSessions: number;
  documentsList: number;
}

function makeSecondaryProbeClient(doc: DocumentRecord): {
  readonly client: ReturnType<typeof createTestInkadeClient>;
  readonly log: SecondaryHttpLog;
} {
  const space = makeTestSpace({ id: doc.spaceId });
  const log: SecondaryHttpLog = {
    revisions: 0,
    templates: 0,
    shareLinks: 0,
    bridgeSessions: 0,
    documentsList: 0,
  };
  const client = createTestInkadeClient();

  client.spaces.list = () => Promise.resolve([space]);
  client.documents.get = () => Promise.resolve(doc);
  client.documents.list = () => {
    log.documentsList += 1;
    return Promise.resolve([doc]);
  };
  client.documents.listRevisions = () => {
    log.revisions += 1;
    return Promise.resolve([
      {
        id: asRevisionId("rev_lazy_1"),
        documentId: doc.id,
        version: 1,
        contentMarkdown: "# Original",
        changeSummary: "Initial",
        actorType: "human",
        actorId: null,
        createdAt: WEB_TEST_ISO,
        batchId: null,
      },
      {
        id: asRevisionId("rev_lazy_2"),
        documentId: doc.id,
        version: 2,
        contentMarkdown: doc.contentMarkdown,
        changeSummary: "Update",
        actorType: "human",
        actorId: null,
        createdAt: WEB_TEST_ISO,
        batchId: null,
      },
    ]);
  };
  client.templates.list = () => {
    log.templates += 1;
    return Promise.resolve([]);
  };
  client.shareLinks.list = () => {
    log.shareLinks += 1;
    return Promise.resolve([
      {
        id: asShareLinkId("shr_lazy_1"),
        workspaceId: doc.workspaceId,
        documentId: doc.id,
        token: "tok_lazy_1",
        scope: "document",
        permissions: "read",
        expiresAt: null,
        revokedAt: null,
        createdByUserId: null,
        createdAt: WEB_TEST_ISO,
      },
    ]);
  };
  client.threadBindings.listBridgeSessions = () => {
    log.bridgeSessions += 1;
    return Promise.resolve([]);
  };
  client.documents.listBacklinks = () => Promise.resolve([]);
  client.documents.unlinkedMentions = () => Promise.resolve([]);
  client.documents.related = () => Promise.resolve([]);
  client.comments.list = () => Promise.resolve([]);
  client.threadBindings.list = () => Promise.resolve([]);
  client.attachments.list = () => Promise.resolve([]);
  client.propertySchemas.list = () => Promise.resolve([]);
  client.pdf.getByDocument = () => Promise.resolve({ asset: null });
  client.auditLogs.list = () => Promise.resolve([]);
  client.views.query = () =>
    Promise.resolve({
      documents: [],
      totalCount: 0,
      limit: 24,
      offset: 0,
      schemaFields: [],
      numericAggregates: [],
    });

  return { client, log };
}

describe("Web secondary document queries lazy gating (Task 3.2)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    if (rendered) {
      await rendered.unmount();
      rendered = null;
    }
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.setState({ documentReviewRequest: null, activeRightRail: null });
  });

  it("emits zero secondary HTTP calls for revisions, templates, share links, bridge sessions, and docs list on normal read open, then fetches immediately when each surface activates", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};

    const doc = makeTestDoc({
      id: asDocumentId("doc_lazy_gate_1"),
      title: "Calm Reader Note",
      version: 2,
      unreadAgentUpdate: false,
      contentMarkdown: "# Calm Reader Note\n\nPlain body without wikilinks.",
    });
    const { client, log } = makeSecondaryProbeClient(doc);
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    rendered = await renderWithApp(
      <DocumentDetailView documentId={doc.id} />,
      { container: harness.container, client, queryClient },
    );

    await waitForCondition(
      () => (harness?.container.textContent?.includes("Calm Reader Note") ? true : null),
      { label: "document rendered in read mode" },
    );
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(log).toEqual({
      revisions: 0,
      templates: 0,
      shareLinks: 0,
      bridgeSessions: 0,
      documentsList: 0,
    });

    // Opening Presentation modal (doc list panel surface) immediately triggers workspace docs query.
    const menuBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="doc-header-menu-trigger"]',
    );
    if (menuBtn) {
      act(() => {
        menuBtn.click();
      });
    }

    // Clicking Phase 2 diff button immediately triggers revisionsQuery (and @agent diff sessions) without breaking header diff flow.
    const diffBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="doc-header-history-review"]',
    );
    expect(diffBtn).not.toBeNull();
    act(() => {
      diffBtn!.click();
    });
    await waitForCondition(
      () =>
        log.revisions > 0 &&
        log.bridgeSessions > 0 &&
        harness?.container.querySelector('[data-slot="document-history-review"]') !== null
          ? true
          : null,
      { label: "revisions fetched when history/diff opens" },
    );
    expect(log.revisions).toBeGreaterThan(0);
    expect(log.templates).toBe(0);
    expect(log.shareLinks).toBe(0);

    // Wikilink syntax in document triggers workspace docs resolution immediately.
    const wikiDoc = makeTestDoc({
      id: asDocumentId("doc_lazy_gate_wiki"),
      title: "Wikilink Doc",
      contentMarkdown: "# Wikilink Doc\n\nLink to [[Other Note]].",
    });
    queryClient.setQueryData(inkadeQueryKeys.document(wikiDoc.id), wikiDoc);
    await rendered.rerender(<DocumentDetailView documentId={wikiDoc.id} />);
    await waitForCondition(
      () => (log.documentsList > 0 ? true : null),
      { label: "wikilink content enables workspace docs query" },
    );

    // Backtick and tilde inkade-view fences both enable workspace docs resolution immediately.
    for (const fence of ["```inkade-view", "~~~  inkade-view"] as const) {
      const prevCount = log.documentsList;
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      const closeFence = fence.startsWith("~~~") ? "~~~" : "```";
      const viewDoc = makeTestDoc({
        id: asDocumentId(`doc_lazy_view_${prevCount}`),
        title: `View Doc ${prevCount}`,
        contentMarkdown: `# View Doc\n\n${fence}\nmode: table\n${closeFence}`,
      });
      queryClient.setQueryData(inkadeQueryKeys.document(viewDoc.id), viewDoc);
      await rendered.rerender(<DocumentDetailView documentId={viewDoc.id} />);
      await waitForCondition(
        () => (log.documentsList > prevCount ? true : null),
        { label: `${fence} enables workspace docs query` },
      );
    }
  });

  it("enables revisions immediately when initialReviewDiff is active, templates on blank draft starter strip, and bridge sessions / share links when Inspector surfaces open", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};

    const doc = makeTestDoc({
      id: asDocumentId("doc_lazy_gate_2"),
      title: "Phase 2 Review Diff Note",
      version: 2,
      unreadAgentUpdate: false,
      contentMarkdown: "# Phase 2 Review Diff Note\n\nBody.",
    });

    // 1. Phase 2 `initialReviewDiff` enables revisions immediately.
    const reviewProbe = makeSecondaryProbeClient(doc);
    const reviewQc = createTestQueryClient();
    reviewQc.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    reviewQc.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    rendered = await renderWithApp(
      <DocumentDetailView documentId={doc.id} initialReviewDiff />,
      { container: harness.container, client: reviewProbe.client, queryClient: reviewQc },
    );
    await waitForCondition(
      () =>
        reviewProbe.log.revisions > 0 &&
        harness?.container.querySelector('[data-slot="document-history-review"]') !== null
          ? true
          : null,
      { label: "initialReviewDiff triggers revisions" },
    );
    await rendered.unmount();
    rendered = null;

    // 2. Blank draft route starter strip enables templates immediately and renders 4 capsules (no redundant blank-article pill).
    const draftProbe = makeSecondaryProbeClient(doc);
    const draftQc = createTestQueryClient();
    draftQc.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    rendered = await renderWithApp(
      <DocumentDetailView isDraftRoute />,
      { container: harness.container, client: draftProbe.client, queryClient: draftQc },
    );
    await waitForCondition(
      () => (draftProbe.log.templates > 0 ? true : null),
      { label: "draft starter strip fetches templates" },
    );
    const strip = harness.container.querySelector('[data-testid="new-doc-starter-strip"]');
    expect(strip).not.toBeNull();
    expect(strip?.querySelector('[data-testid="starter-blank-article"]')).toBeNull();
    const capsuleIds = [...(strip?.querySelectorAll("button[data-testid]") ?? [])].map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(capsuleIds).toEqual([
      "starter-outline-doc",
      "starter-from-template",
      "starter-import-clip",
      "starter-voice-capture",
    ]);
    await rendered.unmount();
    rendered = null;

    // 3. Inspector Annotations tab enables bridge sessions (@agent detection) while keeping shareLinks gated until share opens.
    const inspectorProbe = makeSecondaryProbeClient(doc);
    const inspectorQc = createTestQueryClient();
    inspectorQc.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    inspectorQc.setQueryData(inkadeQueryKeys.document(doc.id), doc);

    rendered = await renderWithApp(
      <DocumentInspectorPanel activeTab="annotations" documentId={doc.id} open />,
      { container: harness.container, client: inspectorProbe.client, queryClient: inspectorQc },
    );
    await waitForCondition(
      () => (inspectorProbe.log.bridgeSessions > 0 ? true : null),
      { label: "inspector annotations checks online bridge sessions" },
    );
    expect(inspectorProbe.log.shareLinks).toBe(0);

    await rendered.rerender(
      <DocumentInspectorPanel
        activeTab="activity"
        documentId={doc.id}
        focusSeq={1}
        focusSubTarget="share"
        open
      />,
    );
    await waitForCondition(
      () => (inspectorProbe.log.shareLinks > 0 ? true : null),
      { label: "inspector share subtarget fetches share links" },
    );
  });
});
