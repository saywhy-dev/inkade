import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  EMPTY_PROJECT_TASK_STATS,
  asDocumentId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type EntityLinkRecord,
  type HandoffDocumentInput,
  type HandoffDocumentResponse,
  type InboxFeedItem,
  type ProjectWithTaskStats,
  type Space,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { inkadeNotifier, type UndoToastActionOptions } from "../shell/notifier.ts";
import { InboxView } from "./InboxView.tsx";

function makeMobileInboxDoc(params: {
  readonly id: string;
  readonly title: string;
  readonly sourceUrl?: string | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly kind?: "clip" | "article" | "outline";
  readonly spaceId?: string;
}): DocumentRecord {
  const common = {
    id: asDocumentId(params.id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId(params.spaceId ?? "spc_inbox"),
    title: params.title,
    slug: params.id,
    contentMarkdown: `Content for ${params.title}`,
    contentText: `Content for ${params.title}`,
    excerpt: `Excerpt for ${params.title}`,
    ...(params.sourceUrl !== undefined ? { sourceUrl: params.sourceUrl } : {}),
    ...(params.sourceMeta !== undefined ? { sourceMeta: params.sourceMeta } : {}),
    triage: { archived: false, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
  } as const;
  if (params.kind === "article") {
    return makeTestDoc({ ...common, kind: "article" });
  }
  if (params.kind === "outline") {
    return makeTestDoc({ ...common, kind: "outline" });
  }
  return makeTestDoc({ ...common, kind: "clip" });
}

function makeTestProjectWithStats(
  id: string,
  spaceId: string,
  keyPrefix: string,
  name: string,
): ProjectWithTaskStats {
  return {
    id: asProjectId(id),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId(spaceId),
    slug: id,
    keyPrefix,
    name,
    summary: "",
    icon: null,
    color: "indigo",
    status: "in_progress",
    leadId: null,
    descriptionDocId: null,
    guidanceDocId: null,
    startDate: null,
    targetDate: null,
    properties: null,
    sortOrder: 0,
    version: 1,
    archivedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    taskStats: EMPTY_PROJECT_TASK_STATS,
  };
}

function makeTestEntityLink(
  overrides: Pick<
    EntityLinkRecord,
    "id" | "srcType" | "srcId" | "srcSpaceId" | "dstType" | "dstId" | "dstSpaceId" | "relationKind"
  >,
): EntityLinkRecord {
  return {
    ...overrides,
    workspaceId: asWorkspaceId("ws_default"),
    dstUnresolvedKey: null,
    anchor: null,
    reanchorStatus: "anchored",
    version: 1,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

function createFeedItems(docs: readonly DocumentRecord[]): readonly InboxFeedItem[] {
  return docs.map((doc) => ({
    kind: "triage",
    id: `triage:${doc.id}`,
    documentId: doc.id,
    spaceId: doc.spaceId,
    documentKind: doc.kind,
    title: doc.title,
    updatedAt: doc.updatedAt,
    isRead: false,
    document: doc,
  }));
}

async function selectClipRowByTitle(
  activeHarness: WebDomHarness,
  titleFragment: string,
): Promise<void> {
  const rowBtn = await waitForCondition(
    () =>
      Array.from(
        activeHarness.container.querySelectorAll<HTMLButtonElement>(
          'button[data-inbox-kind="clip"]',
        ),
      ).find((btn) => btn.textContent?.includes(titleFragment)) ?? null,
    { label: `clip row "${titleFragment}"` },
  );
  act(() => {
    rowBtn.click();
  });
}

describe("Inbox mobile capture provenance filter, badges, safe links, and X4 handoff", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("filters mobile captures via toggle/chips, renders provenance badges and safe links across zh-CN & en-US", async () => {
    const mobileShareDoc = makeMobileInboxDoc({
      id: "doc_mob_share",
      title: "Mobile Shared Guide",
      sourceMeta: {
        captureSource: "mobile_share",
        captureOriginUrl: "https://inkade.app/from-phone",
        captureClient: "inkade-mobile/ios",
      },
    });
    const mobileUnsafeDoc = makeMobileInboxDoc({
      id: "doc_mob_unsafe",
      title: "Mobile Voice Note With Unsafe Fallback",
      sourceUrl: "javascript:alert(1)",
      sourceMeta: {
        captureSource: "mobile_voice",
        captureClient: "inkade-mobile/android",
      },
    });
    const webClipDoc = makeMobileInboxDoc({
      id: "doc_web_clip",
      title: "Desktop Web Clipper Article",
      sourceUrl: "https://example.test/web-clip",
      sourceMeta: {
        captureSource: "web_clipper",
      },
    });
    const allFeedDocs = [mobileShareDoc, mobileUnsafeDoc, webClipDoc];

    const spaces: Space[] = [
      makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
      makeTestSpace({ id: asSpaceId("spc_research"), name: "Research", slug: "research" }),
    ];

    for (const locale of ["zh-CN", "en-US"] as const) {
      initInkadeI18n(locale);
      const activeHarness = installWebDomHarness({ locale });
      harness = activeHarness;
      const client = createTestInkadeClient((input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/whoami")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                principalId: "usr_1",
                workspaceId: "ws_default",
                scope: { permission: "admin", spaceIds: "*" },
              }),
              { status: 200 },
            ),
          );
        }
        if (url.includes("/api/v1/inbox/feed")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                items: createFeedItems(allFeedDocs),
                nextCursor: null,
                counts: {
                  total: 3,
                  unread: 3,
                  triage: 3,
                  agent_update: 0,
                  thread_waiting: 0,
                  comment_reply: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (url.includes("/audit-logs/batches")) {
          return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
        }
        if (url.includes("/workspace/summary")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ clipsCount: 3, unreadDigestDocsCount: 0, unreadCount: 3 }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      });
      client.spaces.list = () => Promise.resolve(spaces);
      client.threadBindings.list = () => Promise.resolve([]);
      client.briefings.listRuns = () => Promise.resolve([]);
      client.documents.get = (docId) =>
        Promise.resolve(allFeedDocs.find((d) => d.id === docId) ?? mobileShareDoc);

      const queryClient = createTestQueryClient();
      const handle = await renderWithApp(
        <InboxView initialItemId={`clip:${mobileShareDoc.id}`} initialTab="clips" />,
        {
          container: activeHarness.container,
          client,
          queryClient,
        },
      );

      try {
        await selectClipRowByTitle(activeHarness, "Mobile Shared Guide");

        const mobileToggle = await waitForCondition(
          () =>
            activeHarness.container.querySelector<HTMLButtonElement>(
              '[data-testid="inbox-mobile-capture-toggle"]',
            ),
          { label: "mobile capture toggle button" },
        );
        expect(mobileToggle.textContent).toContain(t("inbox.mobileCaptureToggle"));

        const detailBadge = await waitForCondition(
          () => activeHarness.container.querySelector('[data-testid="inbox-detail-capture-badge"]'),
          { label: "detail capture badge" },
        );
        expect(detailBadge.textContent).toContain(t("inbox.captureSourceMobileShare"));
        expect(detailBadge.getAttribute("data-capture-source")).toBe("mobile_share");

        const originLink = await waitForCondition(
          () =>
            activeHarness.container.querySelector<HTMLAnchorElement>(
              '[data-testid="inbox-detail-origin-link"]',
            ),
          { label: "safe origin link" },
        );
        expect(originLink.getAttribute("href")).toBe("https://inkade.app/from-phone");

        act(() => {
          mobileToggle.click();
        });
        await waitForCondition(
          () =>
            activeHarness.container.querySelectorAll('button[data-inbox-kind="clip"]').length === 2,
          { label: "filtered down to 2 mobile items" },
        );
        expect(activeHarness.container.textContent).not.toContain("Desktop Web Clipper Article");
        expect(
          activeHarness.container.querySelector('[data-testid="inbox-active-filter-chips"]')
            ?.textContent,
        ).toContain(t("inbox.originMobile"));

        await selectClipRowByTitle(activeHarness, "Mobile Voice Note");
        await waitForCondition(
          () =>
            activeHarness.container
              .querySelector('[data-testid="inbox-detail-capture-badge"]')
              ?.getAttribute("data-capture-source") === "mobile_voice",
          { label: "voice detail badge active" },
        );
        expect(
          activeHarness.container.querySelector('[data-testid="inbox-detail-origin-link"]'),
        ).toBeNull();
      } finally {
        await queryClient.cancelQueries();
        await handle.unmount();
        activeHarness.cleanup();
        harness = null;
      }
    }
  });

  it("executes move_to_target, convert_to_article, and append_to_outline handoffs with expectedVersion & idempotent Undo", async () => {
    initInkadeI18n("en-US");
    const activeHarness = installWebDomHarness({ locale: "en-US" });
    harness = activeHarness;

    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const researchSpace = makeTestSpace({
      id: asSpaceId("spc_research"),
      name: "Research",
      slug: "research",
    });
    const activeProject = makeTestProjectWithStats(
      "prj_alpha",
      researchSpace.id,
      "ALP",
      "Alpha Roadmap",
    );
    const outlineTargetDoc = makeMobileInboxDoc({
      id: "doc_outline_target",
      title: "Architecture Outline",
      kind: "outline",
      spaceId: researchSpace.id,
    });
    const captureDocA = makeMobileInboxDoc({
      id: "doc_handoff_1",
      title: "Captured Insight One",
      sourceUrl: "https://inkade.app/1",
      sourceMeta: { captureSource: "mobile_quick", captureClient: "inkade-mobile/ios" },
    });
    const captureDocB = makeMobileInboxDoc({
      id: "doc_handoff_2",
      title: "Captured Insight Two",
      sourceMeta: { captureSource: "mobile_share", captureOriginUrl: "https://inkade.app/2" },
    });
    const captureDocC = makeMobileInboxDoc({
      id: "doc_handoff_3",
      title: "Captured Insight Three",
      sourceMeta: { captureSource: "mobile_voice" },
    });
    const docsList = [captureDocA, captureDocB, captureDocC, outlineTargetDoc];
    const inboxFeedDocs = [captureDocA, captureDocB, captureDocC];

    const handoffCalls: Array<{ readonly docId: string; readonly input: HandoffDocumentInput }> = [];
    const deletedLinks: string[] = [];
    const deletedNodes: string[] = [];
    const patchedDocs: Array<{ readonly id: string; readonly body: Record<string, unknown> }> = [];
    const trashedDocs: string[] = [];
    const restoredDocs: string[] = [];
    const undoPayloads: UndoToastActionOptions[] = [];

    const withUndoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((opts) => {
      undoPayloads.push(opts);
      return "undo_1";
    });
    const successSpy = spyOn(inkadeNotifier, "success").mockImplementation(() => "ok_1");

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "usr_1",
              workspaceId: "ws_default",
              scope: { permission: "admin", spaceIds: "*" },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/inbox/feed")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: createFeedItems(inboxFeedDocs),
              nextCursor: null,
              counts: {
                total: 3,
                unread: 3,
                triage: 3,
                agent_update: 0,
                thread_waiting: 0,
                comment_reply: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/audit-logs/batches")) {
        return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
      }
      if (url.includes("/workspace/summary")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ clipsCount: 3, unreadDigestDocsCount: 0, unreadCount: 3 }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.spaces.list = () => Promise.resolve([inboxSpace, researchSpace]);
    client.projects.list = () => Promise.resolve([activeProject]);
    client.documents.list = () => Promise.resolve(docsList);
    client.documents.get = (docId) =>
      Promise.resolve(docsList.find((d) => d.id === docId) ?? captureDocA);
    client.threadBindings.list = () => Promise.resolve([]);
    client.briefings.listRuns = () => Promise.resolve([]);
    client.links.delete = (linkId) => {
      deletedLinks.push(linkId);
      return Promise.resolve();
    };
    client.outlineNodes.delete = (nodeId) => {
      deletedNodes.push(nodeId);
      return Promise.resolve([]);
    };
    client.documents.update = (docId, body) => {
      patchedDocs.push({ id: docId, body: { ...body } });
      const base = docsList.find((d) => d.id === docId) ?? captureDocA;
      return Promise.resolve({ ...base, version: base.version + 2 });
    };
    client.documents.trash = (docId) => {
      trashedDocs.push(docId);
      const base = docsList.find((d) => d.id === docId) ?? captureDocB;
      return Promise.resolve({ ...base, trashedAt: WEB_TEST_ISO });
    };
    client.documents.restore = (docId) => {
      restoredDocs.push(docId);
      const base = docsList.find((d) => d.id === docId) ?? captureDocB;
      return Promise.resolve({ ...base, trashedAt: null });
    };
    client.documents.handoff = (docId, input): Promise<HandoffDocumentResponse> => {
      handoffCalls.push({ docId, input });
      const src = docsList.find((d) => d.id === docId) ?? captureDocA;
      if (input.action === "move_to_target") {
        const targetSpaceId = input.targetSpaceId ?? researchSpace.id;
        return Promise.resolve({
          action: "move_to_target",
          sourceDocument: {
            ...src,
            spaceId: targetSpaceId,
            triage: { archived: true, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
            version: src.version + 1,
          },
          targetDocument: null,
          createdNode: null,
          projectLink: makeTestEntityLink({
            id: asLinkId("lnk_move_prj"),
            srcType: "document",
            srcId: src.id,
            srcSpaceId: targetSpaceId,
            dstType: "project",
            dstId: activeProject.id,
            dstSpaceId: activeProject.spaceId,
            relationKind: "relates_to",
          }),
          sourceLink: null,
        });
      }
      if (input.action === "convert_to_article") {
        const targetSpaceId = input.targetSpaceId ?? researchSpace.id;
        return Promise.resolve({
          action: "convert_to_article",
          sourceDocument: { ...src, trashedAt: WEB_TEST_ISO, version: src.version + 1 },
          targetDocument: {
            ...src,
            id: asDocumentId("doc_converted_art"),
            kind: "article",
            spaceId: targetSpaceId,
          },
          createdNode: null,
          projectLink: null,
          sourceLink: makeTestEntityLink({
            id: asLinkId("lnk_conv_src"),
            srcType: "document",
            srcId: "doc_converted_art",
            srcSpaceId: targetSpaceId,
            dstType: "document",
            dstId: src.id,
            dstSpaceId: src.spaceId,
            relationKind: "derived_from",
          }),
        });
      }
      return Promise.resolve({
        action: "append_to_outline",
        sourceDocument: {
          ...src,
          triage: { archived: true, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
          version: src.version + 1,
        },
        targetDocument: outlineTargetDoc,
        createdNode: makeTestNode({
          id: asOutlineNodeId("nod_handoff_1"),
          documentId: outlineTargetDoc.id,
        }),
        projectLink: null,
        sourceLink: makeTestEntityLink({
          id: asLinkId("lnk_outline_src"),
          srcType: "document",
          srcId: src.id,
          srcSpaceId: src.spaceId,
          dstType: "outline_node",
          dstId: "nod_handoff_1",
          dstSpaceId: outlineTargetDoc.spaceId,
          relationKind: "relates_to",
        }),
      });
    };

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <InboxView initialItemId={`clip:${captureDocA.id}`} initialTab="clips" />,
      { container: activeHarness.container, client, queryClient },
    );

    try {
      await selectClipRowByTitle(activeHarness, "Captured Insight One");

      // 1. Move to Target Space & undo twice (verifying idempotent single undo execution)
      const handoffBtn1 = await waitForCondition(
        () =>
          activeHarness.container.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-trigger"]',
          ),
        { label: "handoff trigger 1" },
      );
      act(() => {
        handoffBtn1.click();
      });
      const projectSelectTrigger = await waitForCondition(
        () =>
          activeHarness.container.ownerDocument.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-project-select"]',
          ),
        { label: "handoff project select" },
      );
      act(() => {
        projectSelectTrigger.click();
      });
      const projectOption = await waitForCondition(
        () =>
          Array.from(
            activeHarness.container.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]'),
          ).find((el) => el.textContent?.includes("Alpha Roadmap")) ?? null,
        { label: "project option Alpha Roadmap" },
      );
      act(() => {
        projectOption.click();
      });
      const moveBtn = await waitForCondition(
        () =>
          activeHarness.container.ownerDocument.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-move-btn"]',
          ),
        { label: "handoff move button" },
      );
      act(() => {
        moveBtn.click();
      });
      await waitForCondition(() => handoffCalls.length === 1, { label: "move_to_target recorded" });
      expect(handoffCalls[0]).toEqual({
        docId: captureDocA.id,
        input: {
          action: "move_to_target",
          targetSpaceId: researchSpace.id,
          targetProjectId: activeProject.id,
          expectedVersion: captureDocA.version,
        },
      });
      const undo0 = undoPayloads[0];
      if (!undo0) throw new Error("expected first undo payload");
      await act(async () => {
        await undo0.onUndo();
        await undo0.onUndo();
      });
      expect(deletedLinks).toEqual(["lnk_move_prj"]);
      expect(patchedDocs).toEqual([
        {
          id: captureDocA.id,
          body: {
            spaceId: inboxSpace.id,
            triage: { archived: false },
            expectedVersion: captureDocA.version + 1,
          },
        },
      ]);

      // 2. Select docB and trigger Expand to Article + Undo
      await selectClipRowByTitle(activeHarness, "Captured Insight Two");
      const handoffBtn2 = await waitForCondition(
        () =>
          activeHarness.container.textContent?.includes("Captured Insight Two")
            ? activeHarness.container.querySelector<HTMLButtonElement>(
                '[data-testid="inbox-handoff-trigger"]',
              )
            : null,
        { label: "docB active" },
      );
      act(() => {
        handoffBtn2.click();
      });
      const convertBtn = await waitForCondition(
        () =>
          activeHarness.container.ownerDocument.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-convert-btn"]',
          ),
        { label: "handoff convert button" },
      );
      act(() => {
        convertBtn.click();
      });
      await waitForCondition(() => handoffCalls.length === 2, {
        label: "convert_to_article recorded",
      });
      expect(handoffCalls[1]).toEqual({
        docId: captureDocB.id,
        input: {
          action: "convert_to_article",
          targetSpaceId: researchSpace.id,
          expectedVersion: captureDocB.version,
        },
      });
      const undo1 = undoPayloads[1];
      if (!undo1) throw new Error("expected second undo payload");
      await act(async () => {
        await undo1.onUndo();
      });
      expect(deletedLinks).toContain("lnk_conv_src");
      expect(trashedDocs).toEqual(["doc_converted_art"]);
      expect(restoredDocs).toEqual([captureDocB.id]);

      // 3. Select docC and trigger Append to Outline + Undo
      await selectClipRowByTitle(activeHarness, "Captured Insight Three");
      const handoffBtn3 = await waitForCondition(
        () =>
          activeHarness.container.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-trigger"]',
          ),
        { label: "docC active" },
      );
      act(() => {
        handoffBtn3.click();
      });
      const outlineBtn = await waitForCondition(
        () =>
          activeHarness.container.ownerDocument.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-outline-btn"]:not([disabled])',
          ),
        { label: "handoff outline button enabled" },
      );
      act(() => {
        outlineBtn.click();
      });
      await waitForCondition(() => handoffCalls.length === 3, {
        label: "append_to_outline recorded",
      });
      expect(handoffCalls[2]).toEqual({
        docId: captureDocC.id,
        input: {
          action: "append_to_outline",
          targetOutlineDocumentId: outlineTargetDoc.id,
          expectedVersion: captureDocC.version,
        },
      });
      const undo2 = undoPayloads[2];
      if (!undo2) throw new Error("expected third undo payload");
      await act(async () => {
        await undo2.onUndo();
      });
      expect(deletedLinks).toContain("lnk_outline_src");
      expect(deletedNodes).toEqual(["nod_handoff_1"]);
      expect(patchedDocs).toContainEqual({
        id: captureDocC.id,
        body: {
          triage: { archived: false },
          expectedVersion: captureDocC.version + 1,
        },
      });
    } finally {
      withUndoSpy.mockRestore();
      successSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("enforces fail-closed Scoped Token read-only hiding and surfaces 403 server errors without local corruption", async () => {
    initInkadeI18n("en-US");
    const activeHarness = installWebDomHarness({ locale: "en-US" });
    harness = activeHarness;
    const inboxSpace = makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" });
    const doc = makeMobileInboxDoc({
      id: "doc_scoped",
      title: "Scoped Captured Note",
      sourceMeta: { captureSource: "mobile_quick" },
    });

    // Part A: Read-only operator token hides handoff menu completely
    const readOnlyQueryClient = createTestQueryClient();
    readOnlyQueryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "tok_ro",
      workspaceId: "ws_default",
      scope: { permission: "read", spaceIds: ["spc_inbox"] },
    });
    const roClient = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "tok_ro",
              workspaceId: "ws_default",
              scope: { permission: "read", spaceIds: ["spc_inbox"] },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/inbox/feed")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: createFeedItems([doc]),
              nextCursor: null,
              counts: {
                total: 1,
                unread: 1,
                triage: 1,
                agent_update: 0,
                thread_waiting: 0,
                comment_reply: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    roClient.spaces.list = () => Promise.resolve([inboxSpace]);
    roClient.threadBindings.list = () => Promise.resolve([]);
    roClient.briefings.listRuns = () => Promise.resolve([]);
    roClient.documents.get = () => Promise.resolve(doc);

    const roHandle = await renderWithApp(
      <InboxView initialItemId={`clip:${doc.id}`} initialTab="clips" />,
      { container: activeHarness.container, client: roClient, queryClient: readOnlyQueryClient },
    );
    try {
      await selectClipRowByTitle(activeHarness, "Scoped Captured Note");
      await waitForCondition(
        () => activeHarness.container.querySelector('[data-testid="inbox-detail-capture-badge"]'),
        { label: "read-only detail rendered" },
      );
      expect(
        activeHarness.container.querySelector('[data-testid="inbox-handoff-trigger"]'),
      ).toBeNull();
    } finally {
      await readOnlyQueryClient.cancelQueries();
      await roHandle.unmount();
    }

    // Part B: Write-scoped token hitting 403 FORBIDDEN on server surfaces notifier error cleanly
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => "err_1");
    const scopedWriteClient = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "tok_scoped",
              workspaceId: "ws_default",
              scope: { permission: "write", spaceIds: ["spc_inbox"] },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/inbox/feed")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: createFeedItems([doc]),
              nextCursor: null,
              counts: {
                total: 1,
                unread: 1,
                triage: 1,
                agent_update: 0,
                thread_waiting: 0,
                comment_reply: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    const restrictedSpace = makeTestSpace({
      id: asSpaceId("spc_restricted"),
      name: "Restricted",
      slug: "restricted",
    });
    scopedWriteClient.spaces.list = () => Promise.resolve([inboxSpace, restrictedSpace]);
    scopedWriteClient.projects.list = () => Promise.resolve([]);
    scopedWriteClient.documents.list = () => Promise.resolve([doc]);
    scopedWriteClient.documents.get = () => Promise.resolve(doc);
    scopedWriteClient.threadBindings.list = () => Promise.resolve([]);
    scopedWriteClient.briefings.listRuns = () => Promise.resolve([]);
    scopedWriteClient.documents.handoff = () =>
      Promise.reject(new InkadeApiError(403, "FORBIDDEN", "Target space out of token scope"));

    const writeQueryClient = createTestQueryClient();
    const writeHandle = await renderWithApp(
      <InboxView initialItemId={`clip:${doc.id}`} initialTab="clips" />,
      { container: activeHarness.container, client: scopedWriteClient, queryClient: writeQueryClient },
    );
    try {
      await selectClipRowByTitle(activeHarness, "Scoped Captured Note");
      const handoffTrigger = await waitForCondition(
        () =>
          activeHarness.container.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-trigger"]',
          ),
        { label: "scoped write handoff trigger" },
      );
      act(() => {
        handoffTrigger.click();
      });
      const moveBtn = await waitForCondition(
        () =>
          activeHarness.container.ownerDocument.querySelector<HTMLButtonElement>(
            '[data-testid="inbox-handoff-move-btn"]',
          ),
        { label: "scoped write move btn" },
      );
      act(() => {
        moveBtn.click();
      });
      await waitForCondition(() => errorSpy.mock.calls.length > 0, {
        label: "403 error notified cleanly",
      });
      expect(errorSpy.mock.calls[0]?.[0]).toBe(t("inbox.handoffFailed"));
    } finally {
      errorSpy.mockRestore();
      await writeQueryClient.cancelQueries();
      await writeHandle.unmount();
    }
  });
});
