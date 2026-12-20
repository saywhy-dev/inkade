import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  type CreateTaskInput,
  asEntityPropertySchemaId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  COMMENT_COLORS,
  type EntityCommentListItem,
  type EntityPropertySchema,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, useRef } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { HighlightFeedCard } from "./components/HighlightFeedCard.tsx";
import { HighlightsToolbar } from "./components/HighlightsToolbar.tsx";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import {
  useQuoteCommentToDailyMutation,
  useSaveContextPackMutation,
} from "./hooks/useLibraryExtrasMutations.ts";
import { useLibrarySpacesMeta } from "./library-queries.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

describe("Library V2 (EntityPropertySchema, EntityCommentListItem, pinnedEntities)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders all 6 V2 CommentColor swatches, paginates /api/v1/comments, and dispatches resolve/reopen", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const docId = asDocumentId("doc_v2_notes");

    const openComment: EntityCommentListItem = {
      id: asEntityCommentId("cmt_sky_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: docId,
      parentId: null,
      anchorKind: "text_quote",
      color: "sky",
      anchor: { quote: "Sky quote excerpt" },
      bodyMarkdown: "Verify edge case",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Architecture Spec",
      targetTags: ["v2"],
    };

    let resolvedId: string | null = null;
    const opened: Array<{ docId: string; commentId?: string | undefined }> = [];

    const client = createTestInkadeClient();
    client.comments.listPage = () =>
      Promise.resolve({ comments: [openComment], total: 1, hasMore: false });
    client.comments.resolve = (id) => {
      resolvedId = id;
      return Promise.resolve({ ...openComment, status: "resolved" });
    };

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={(id, opts) => opened.push({ docId: id, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client },
    );

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlight-feed-card-cmt_sky_1"]') !== null,
      { label: "sky comment card rendered" },
    );

    for (const color of COMMENT_COLORS.values) {
      expect(harness.container.querySelector(`[data-testid="highlights-color-${color}"]`)).not.toBeNull();
    }

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlight-doc-link-cmt_sky_1"]')
        ?.click();
    });
    expect(opened).toEqual([{ docId, commentId: "cmt_sky_1" }]);

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlight-resolve-btn-cmt_sky_1"]')
        ?.click();
    });
    await waitForCondition(() => resolvedId === "cmt_sky_1", { label: "resolve comment called" });
  });

  it("turns one highlight into a real task carrying its quote and source reference", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const docId = asDocumentId("doc_task_seed");
    const highlight: EntityCommentListItem = {
      id: asEntityCommentId("cmt_to_task"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: docId,
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Ship the onboarding rewrite" },
      bodyMarkdown: "Owner asked for it twice",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Launch Plan",
    };

    const createInputs: CreateTaskInput[] = [];
    const client = createTestInkadeClient();
    client.comments.listPage = () =>
      Promise.resolve({ comments: [highlight], total: 1, hasMore: false });
    client.tasks.create = (input) => {
      createInputs.push(input);
      return Promise.resolve({
        id: "tsk_from_highlight",
        spaceId: space.id,
        title: "Ship the onboarding rewrite",
        statusId: "wfs_todo",
        priority: "none",
        descriptionMarkdown: "",
        properties: {},
        tags: [],
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      } as unknown as Awaited<ReturnType<typeof client.tasks.create>>);
    };

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        spaces={[space]}
      />,
      { container: harness.container, client },
    );

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlight-to-task-btn-cmt_to_task"]') !== null,
      { label: "highlight to task action rendered" },
    );

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlight-to-task-btn-cmt_to_task"]')
        ?.click();
    });

    await waitForCondition(() => createInputs.length > 0, { label: "task.create called" });
    expect(createInputs[0]?.title).toBe("Ship the onboarding rewrite");
    expect(createInputs[0]?.spaceId).toBe(space.id);
    expect(String(createInputs[0]?.descriptionMarkdown)).toContain("> Ship the onboarding rewrite");
    expect(String(createInputs[0]?.descriptionMarkdown)).toContain("[[Launch Plan]]");
    await waitForCondition(
      () => harness!.document.body.textContent?.includes("Highlight turned into a task") ?? false,
      { label: "conversion toast shown" },
    );
  });

  it("resolves V2 EntityPropertySchema, groups document AdeThreadBindings, and saves pinnedEntities ContextPack", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering" });
    const doc = makeTestDoc({ id: asDocumentId("doc_eng_1"), spaceId: space.id, title: "Eng Note" });
    const schema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_eng"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      entityType: "document",
      scopeType: "space",
      scopeId: space.id,
      fields: [
        {
          key: "stage",
          label: "Stage",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
      schemaVersion: 1,
      updatedAt: WEB_TEST_ISO,
    };

    const docBinding = makeTestBinding({
      id: asThreadBindingId("bnd_doc_only"),
      target: { entityType: "document", entityId: doc.id },
    });
    const taskBinding = makeTestBinding({
      id: asThreadBindingId("bnd_task_ignored"),
      target: { entityType: "task", entityId: "tsk_1" },
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), [schema]);
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[doc]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [docBinding, taskBinding]);

    let capturedPackInput: unknown = null;
    const client = createTestInkadeClient();
    client.contextPacks.create = (input) => {
      capturedPackInput = input;
      return Promise.resolve({
        id: "pack_1" as never,
        workspaceId: asWorkspaceId("ws_default"),
        slug: "eng-pack",
        name: input.name,
        description: input.description ?? "",
        rules: {
          pinnedEntities: [],
          summaryOnlyEntities: [],
          excludedEntities: [],
          includeLinkHops: 0,
          allowedTrustTiers: ["owner_authored", "agent_authored"],
          includeOpenTasks: false,
          includeRecentComments: false,
          excludeSystem: true,
        },
        maxTokens: 12000,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      });
    };

    let metaResult!: ReturnType<typeof useLibrarySpacesMeta>;
    let workspaceResult!: ReturnType<typeof useLibraryWorkspace>;
    let savePackMut!: ReturnType<typeof useSaveContextPackMutation>;

    function Probe() {
      const scrollRef = useRef<((id: typeof doc.id) => void) | null>(null);
      metaResult = useLibrarySpacesMeta(space.id, null);
      workspaceResult = useLibraryWorkspace({ spaceId: space.id, scrollToDocIdRef: scrollRef });
      savePackMut = useSaveContextPackMutation();
      return (
        <div>
          <HighlightsToolbar colorCounts={{ amber: 1, rose: 0, emerald: 0, sky: 0, violet: 0, slate: 0 }} colorFilter={null} onColorFilterChange={() => undefined} onSearchTextChange={() => undefined} onStatusFilterChange={() => undefined} searchText="" statusFilter="all" total={1} />
          <HighlightFeedCard
            convertingToTask={false}
            isQuoting={false}
            isReadOnly
            isSelected={false}
            item={{
              id: asEntityCommentId("cmt_card"),
              workspaceId: asWorkspaceId("ws_default"),
              spaceId: space.id,
              targetType: "project",
              targetId: "prj_1",
              parentId: null,
              anchorKind: "entity",
              color: "violet",
              anchor: null,
              bodyMarkdown: "Project level comment",
              status: "open",
              trustTier: "owner_authored",
              authorType: "human",
              authorId: null,
              authorName: "Owner",
              bindingId: null,
              wakeEventId: null,
              sentToAgentAt: null,
              resolvedAt: null,
              resolvedByType: null,
              version: 1,
              createdAt: WEB_TEST_ISO,
              updatedAt: WEB_TEST_ISO,
              deletedAt: null,
              targetTitle: "Kernel V2",
            }}
            onOpenTarget={() => undefined}
            onConvertToTask={() => undefined}
            onQuoteToDaily={() => undefined}
            onReopen={() => undefined}
            onResolve={() => undefined}
            onToggleSelect={() => undefined}
            space={space}
          />
        </div>
      );
    }

    rendered = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });

    expect(metaResult.activeSchemaFields.map((f) => f.key)).toEqual(["stage"]);
    expect(workspaceResult.bindingsByDocId.get(doc.id)?.map((b) => b.id)).toEqual([docBinding.id]);

    await act(async () => {
      await savePackMut.mutateAsync({ name: "My Pack", docIds: [doc.id] });
    });
    expect(capturedPackInput).toMatchObject({
      name: "My Pack",
      rules: {
        pinnedEntities: [{ entityType: "document", entityId: doc.id }],
        excludeSystem: true,
      },
    });
  });

  it("copies sourced highlight markdown and inserts selected highlights into a target article with dedupe", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const targetDoc = makeTestDoc({
      id: asDocumentId("doc_insert_target"),
      spaceId: space.id,
      title: "Target Article",
      contentMarkdown: "# Target Article\n\n## Notes\n\nExisting body",
      version: 4,
    });
    const makeHighlight = (
      id: string,
      overrides: Partial<EntityCommentListItem>,
    ): EntityCommentListItem => ({
      id: asEntityCommentId(id),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: asDocumentId("doc_src_a"),
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Quote" },
      bodyMarkdown: "",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Source A",
      ...overrides,
    });
    const highlight1 = makeHighlight("cmt_src_1", {
      anchor: { quote: "Quote one", headingSlug: "intro" },
      bodyMarkdown: "Note one",
      targetTitle: "Source A",
    });
    const highlight2 = makeHighlight("cmt_src_2", {
      anchor: { quote: "Quote two" },
      targetId: asDocumentId("doc_src_b"),
      targetTitle: "Source B",
    });

    const copied: string[] = [];
    Object.defineProperty(harness.window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    });

    const patchCalls: Array<{
      readonly id: typeof targetDoc.id;
      readonly input: Parameters<ReturnType<typeof createTestInkadeClient>["documents"]["patchSection"]>[1];
    }> = [];
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    const client = createTestInkadeClient();
    client.comments.listPage = () =>
      Promise.resolve({ comments: [highlight1, highlight2], total: 2, hasMore: false });
    client.documents.list = () => Promise.resolve([targetDoc]);
    client.documents.get = () => Promise.resolve(targetDoc);
    client.documents.patchSection = async (id, input) => {
      patchCalls.push({ id, input });
      await patchGate;
      return { ...targetDoc, version: 5, contentMarkdown: `${targetDoc.contentMarkdown}\n\npatched` };
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [targetDoc]);

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        spaces={[space]}
      />,
      { container: harness.container, client, queryClient },
    );

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlight-feed-card-cmt_src_1"]') !== null,
      { label: "source highlight cards rendered" },
    );
    const selectCard = (id: string): void => {
      const checkbox = harness!.container.querySelector<HTMLElement>(
        `[data-testid="highlight-feed-card-${id}"] [role="checkbox"]`,
      );
      if (!checkbox) throw new Error(`Expected checkbox for ${id}`);
      act(() => {
        checkbox.click();
      });
    };
    selectCard("cmt_src_1");
    selectCard("cmt_src_2");

    const copySourcedBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="highlights-bulk-copy-sourced-btn"]'),
      { label: "copy sourced button" },
    );
    act(() => {
      copySourcedBtn.click();
    });
    await waitForCondition(() => copied.length === 1, { label: "sourced markdown copied" });
    expect(copied[0]).toContain("> Quote one ([[Source A#intro]])");
    expect(copied[0]).toContain("Note one");
    expect(copied[0]).toContain("> Quote two ([[Source B]])");

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlights-bulk-insert-article-btn"]')
        ?.click();
    });
    const targetOption = await waitForCondition(
      () => harness!.document.querySelector<HTMLButtonElement>(`[data-testid="highlights-insert-target-${targetDoc.id}"]`),
      { label: "target article option" },
    );
    act(() => {
      targetOption.click();
    });
    const confirmBtn = await waitForCondition(
      () => {
        const button = harness!.document.querySelector<HTMLButtonElement>('[data-testid="highlights-insert-confirm-btn"]');
        return button && !button.disabled ? button : null;
      },
      { label: "insert confirm enabled" },
    );
    const infoSpy = spyOn(inkadeNotifier, "info");
    act(() => {
      confirmBtn.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true, cancelable: true }));
      confirmBtn.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await waitForCondition(() => patchCalls.length === 1, { label: "single patchSection call" });
    const cancelDuringInsert = harness.document.body.querySelector<HTMLButtonElement>(
      '[data-testid="highlights-insert-dialog"] button',
    );
    // First dialog button is Cancel; it must be locked while the insert is still in flight.
    const allDialogButtons = Array.from(
      harness.document.body.querySelectorAll<HTMLButtonElement>(
        '[data-testid="highlights-insert-dialog"] button',
      ),
    );
    const lockedCancel = allDialogButtons.find((button) => button.textContent?.includes("Cancel"));
    expect(lockedCancel?.disabled).toBe(true);
    expect(cancelDuringInsert).not.toBeNull();
    expect(patchCalls[0]?.id).toBe(targetDoc.id);
    expect(patchCalls[0]?.input).toMatchObject({
      headingPath: ["Target Article", "Notes"],
      mode: "append",
      expectedVersion: 4,
    });
    expect(String(patchCalls[0]?.input.markdown)).toContain("> Quote one ([[Source A#intro]])");
    releasePatch();
    await waitForCondition(
      () => harness!.document.querySelector('[data-testid="highlights-insert-dialog"]') === null,
      { label: "insert dialog closed after success" },
    );
    expect(patchCalls).toHaveLength(1);

    // Repeating the same insert within the cooldown shows a lightweight duplicate hint.
    selectCard("cmt_src_1");
    selectCard("cmt_src_2");
    const reopenInsertBtn = await waitForCondition(
      () =>
        harness!.container.querySelector<HTMLButtonElement>(
          '[data-testid="highlights-bulk-insert-article-btn"]',
        ),
      { label: "bulk insert button reappeared" },
    );
    act(() => {
      reopenInsertBtn.click();
    });
    const reopenedTarget = await waitForCondition(
      () =>
        harness!.document.querySelector<HTMLButtonElement>(
          `[data-testid="highlights-insert-target-${targetDoc.id}"]`,
        ),
      { label: "reopened insert target option" },
    );
    act(() => {
      reopenedTarget.click();
    });
    const reopenedConfirm = await waitForCondition(
      () => {
        const button = harness!.document.querySelector<HTMLButtonElement>(
          '[data-testid="highlights-insert-confirm-btn"]',
        );
        return button && !button.disabled ? button : null;
      },
      { label: "reopened insert confirm enabled" },
    );
    act(() => {
      reopenedConfirm.click();
    });
    await waitForCondition(() => infoSpy.mock.calls.length > 0, {
      label: "duplicate insert cooldown hint shown",
    });
    expect(infoSpy.mock.calls[0]?.[0]).toContain("just inserted");
    expect(patchCalls).toHaveLength(1);
    infoSpy.mockRestore();
  });

  it("gates highlight insert by write permission and excludes clip, hidden, and out-of-scope target docs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const allowedSpace = makeTestSpace({ id: asSpaceId("spc_insert_allowed"), name: "Allowed" });
    const restrictedSpace = makeTestSpace({
      id: asSpaceId("spc_insert_restricted"),
      name: "Restricted",
    });
    const article = makeTestDoc({
      id: asDocumentId("doc_insert_allowed_article"),
      spaceId: allowedSpace.id,
      title: "Allowed Article",
    });
    const clip = makeTestDoc({
      id: asDocumentId("doc_insert_clip"),
      spaceId: allowedSpace.id,
      kind: "clip",
      title: "Clip Target",
    });
    const hidden = makeTestDoc({
      id: asDocumentId("doc_insert_hidden"),
      spaceId: allowedSpace.id,
      title: "Hidden Article",
      visibility: "system_hidden",
    });
    const restricted = makeTestDoc({
      id: asDocumentId("doc_insert_restricted"),
      spaceId: restrictedSpace.id,
      title: "Restricted Article",
    });
    const highlight: EntityCommentListItem = {
      id: asEntityCommentId("cmt_insert_permission"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: allowedSpace.id,
      targetType: "document",
      targetId: asDocumentId("doc_source_permission"),
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Permission quote" },
      bodyMarkdown: "Note",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Source",
    };
    const client = createTestInkadeClient();
    client.comments.listPage = () =>
      Promise.resolve({ comments: [highlight], total: 1, hasMore: false });
    client.documents.list = () => Promise.resolve([article, clip, hidden, restricted]);
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "user",
      scope: {
        permission: "write",
        spaceIds: [allowedSpace.id],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [
      article,
      clip,
      hidden,
      restricted,
    ]);

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={() => {}}
        spaces={[allowedSpace, restrictedSpace]}
      />,
      { container: harness.container, client, queryClient },
    );
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlight-feed-card-cmt_insert_permission"]'),
      { label: "permission highlight card" },
    );
    const checkbox = harness.container.querySelector<HTMLElement>(
      '[data-testid="highlight-feed-card-cmt_insert_permission"] [role="checkbox"]',
    )!;
    act(() => {
      checkbox.click();
    });
    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlights-bulk-insert-article-btn"]')
        ?.click();
    });
    const optionIds = await waitForCondition(
      () => {
        const options = [
          ...harness!.document.querySelectorAll<HTMLElement>(
            '[data-slot="select-popover-option"][data-testid^="highlights-insert-target-doc_"]',
          ),
        ];
        return options.length > 0 ? options.map((option) => option.getAttribute("data-testid")) : null;
      },
      { label: "filtered insert target options" },
    );
    expect(optionIds).toEqual([`highlights-insert-target-${article.id}`]);
  });

  it("deduplicates repeated quote-to-daily submissions for the same highlight", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research") });
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_dedupe_lib"),
      kind: "outline",
      dailyDate: "2026-12-01",
      title: "2026-12-01",
    });
    const highlight: EntityCommentListItem = {
      id: asEntityCommentId("cmt_daily_dedupe_lib"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: asDocumentId("doc_src_daily"),
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Daily quote" },
      bodyMarkdown: "Daily note",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Daily Source",
    };
    let createCalls = 0;
    const client = createTestInkadeClient();
    client.documents.getDaily = () =>
      Promise.resolve({ document: dailyDoc, nodes: [], created: false });
    client.outlineNodes.create = (input) => {
      createCalls += 1;
      return Promise.resolve(
        makeTestNode({
          id: asOutlineNodeId("nod_daily_dedupe_lib"),
          documentId: dailyDoc.id,
          contentMarkdown: input.contentMarkdown,
        }),
      );
    };

    let quoteMutation!: ReturnType<typeof useQuoteCommentToDailyMutation>;
    function Probe() {
      quoteMutation = useQuoteCommentToDailyMutation();
      return null;
    }
    const queryClient = createTestQueryClient();
    rendered = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });

    await act(async () => {
      await Promise.all([
        quoteMutation.mutateAsync(highlight),
        quoteMutation.mutateAsync(highlight),
      ]);
    });
    expect(createCalls).toBe(1);
  });

  it("hides the highlight insert entry for append-only scopes but keeps copy actions available", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_append_only"), name: "Append Only" });
    const highlight: EntityCommentListItem = {
      id: asEntityCommentId("cmt_append_only"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: asDocumentId("doc_append_source"),
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Append-only quote" },
      bodyMarkdown: "Note",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Source",
    };
    const client = createTestInkadeClient();
    client.comments.listPage = () =>
      Promise.resolve({ comments: [highlight], total: 1, hasMore: false });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "token",
      scope: { permission: "append", spaceIds: "*", denyHardDelete: true },
    });

    rendered = await renderWithApp(
      <LibraryHighlightsMode isReadOnly={false} onOpenDocument={() => {}} spaces={[space]} />,
      { container: harness.container, client, queryClient },
    );
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlight-feed-card-cmt_append_only"]'),
      { label: "append-only highlight card" },
    );
    const checkbox = harness.container.querySelector<HTMLElement>(
      '[data-testid="highlight-feed-card-cmt_append_only"] [role="checkbox"]',
    )!;
    act(() => {
      checkbox.click();
    });
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlights-bulk-copy-btn"]'),
      { label: "bulk copy action available" },
    );
    expect(
      harness.container.querySelector('[data-testid="highlights-bulk-insert-article-btn"]'),
    ).toBeNull();
  });
});
