import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  parseMobileHostMessage,
  type DocumentHighlight,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
  type WorkspaceHighlightItem,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { toMobileCanvasInitMessage } from "../editor/editor-canvas-mappers.ts";
import { buildThemePayloadFromMobileTheme } from "../editor/editor-canvas-protocol.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import { buildMobileTheme } from "../theme/tokens.ts";

let LibraryDocumentRow: typeof import("../features/library/LibraryDocumentRow.tsx").LibraryDocumentRow;
let LibraryHighlightsFeed: typeof import("../features/library/LibraryHighlightsFeed.tsx").LibraryHighlightsFeed;
let TaskDetailSheet: typeof import("../features/tasks/TaskDetailSheet.tsx").TaskDetailSheet;

let activeScreen: RenderedMobileScreen | null = null;

const WS_ID = asWorkspaceId("ws_wave4a");
const SPC_ID = asSpaceId("spc_wave4a");
const NOW = "2026-12-09T09:00:00.000Z";

function makeSpace(): Space {
  return {
    id: SPC_ID,
    workspaceId: WS_ID,
    parentId: null,
    slug: "research",
    name: "Research",
    color: "indigo",
    sortOrder: 0,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeDocSummary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: asDocumentId("doc_row_1"),
    workspaceId: WS_ID,
    spaceId: SPC_ID,
    kind: "article",
    visibility: "user",
    title: "Architecture Spec",
    slug: "architecture-spec",
    dailyDate: null,
    excerpt: "Core design doc",
    tags: ["arch"],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  LibraryDocumentRow = (await import("../features/library/LibraryDocumentRow.tsx")).LibraryDocumentRow;
  LibraryHighlightsFeed = (await import("../features/library/LibraryHighlightsFeed.tsx"))
    .LibraryHighlightsFeed;
  TaskDetailSheet = (await import("../features/tasks/TaskDetailSheet.tsx")).TaskDetailSheet;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Wave 4A mobile UI & bridge alignment", () => {
  test("LibraryDocumentRow renders optional doc.icon prefix and doc.docStatus badge with zero clutter when null", async () => {
    const space = makeSpace();
    const spaceById = new Map([[space.id, space]]);
    const kindLabels = { article: "Article", clip: "Clip", outline: "Outline" } as const;

    const emojiDoc = makeDocSummary({
      id: asDocumentId("doc_emoji"),
      title: "Field Notes",
      icon: "📝",
      docStatus: "evergreen",
    });
    const solarDoc = makeDocSummary({
      id: asDocumentId("doc_solar"),
      title: "Design Review",
      icon: "BookOpen",
      docStatus: "draft",
    });
    const plainDoc = makeDocSummary({
      id: asDocumentId("doc_plain"),
      title: "Plain Note",
      icon: null,
      docStatus: null,
    });

    const screen = await renderMobileScreen(
      <>
        <LibraryDocumentRow
          doc={emojiDoc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale="en-US"
          hapticsEnabled={false}
        />
        <LibraryDocumentRow
          doc={solarDoc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale="en-US"
          hapticsEnabled={false}
        />
        <LibraryDocumentRow
          doc={plainDoc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale="en-US"
          hapticsEnabled={false}
        />
      </>,
    );
    activeScreen = screen;

    expect(screen.getByText("📝 Field Notes")).toBeTruthy();
    expect(screen.getByTestId("library-doc-status-doc_emoji").textContent).toBe(
      enUS.document.statusEvergreen,
    );
    expect(screen.getByText("Design Review")).toBeTruthy();
    expect(screen.getByTestId("library-doc-status-doc_solar").textContent).toBe(
      enUS.document.statusDraft,
    );
    expect(screen.getByText("Plain Note")).toBeTruthy();
    expect(screen.queryByTestId("library-doc-status-doc_plain")).toBeNull();
  });

  test("LibraryHighlightsFeed renders anchorKind='document' discussions with discussionsTitle and noteMarkdown", async () => {
    const space = makeSpace();
    const spaceById = new Map([[space.id, space]]);
    const discussionHighlight: WorkspaceHighlightItem = {
      id: asHighlightId("hl_doc_discussion"),
      workspaceId: WS_ID,
      documentId: asDocumentId("doc_1"),
      anchorKind: "document",
      quote: "",
      prefixContext: "",
      suffixContext: "",
      color: "blue",
      noteMarkdown: "Global structural critique across sections",
      bindingId: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      createdAt: NOW,
      updatedAt: NOW,
      documentTitle: "RFC-001",
      documentKind: "article",
      spaceId: SPC_ID,
      documentTags: [],
    };
    const quoteHighlight: WorkspaceHighlightItem = {
      ...discussionHighlight,
      id: asHighlightId("hl_quote_1"),
      anchorKind: "quote",
      quote: "Quoted passage stays anchored",
      noteMarkdown: "",
      createdAt: "2026-12-09T08:00:00.000Z",
    };

    const screen = await renderMobileScreen(
      <LibraryHighlightsFeed spaceId={null} spaceById={spaceById} />,
      {
        seedData: {
          workspaceHighlights: [discussionHighlight, quoteHighlight],
        },
      },
    );
    activeScreen = screen;

    const headerBadge = await screen.waitFor(() =>
      screen.queryByTestId("highlight-discussion-header-hl_doc_discussion"),
    );
    expect(headerBadge.textContent).toContain(enUS.document.discussionsTitle);
    expect(screen.getByText("Global structural critique across sections")).toBeTruthy();
    expect(screen.getByText("Quoted passage stays anchored")).toBeTruthy();
    expect(screen.queryByTestId("highlight-discussion-header-hl_quote_1")).toBeNull();
  });

  test("TaskDetailSheet shows source-document provenance link when sourceDocId differs from document.id", async () => {
    const openedDocIds: string[] = [];
    const taskWithProvenance: WorkspaceTaskItem = {
      sourceEngine: "outline",
      node: {
        id: asOutlineNodeId("nod_prov"),
        documentId: asDocumentId("doc_daily"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Follow up on architectural critique",
        contentText: "Follow up on architectural critique",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        sourceDocId: asDocumentId("doc_clip_source"),
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
      document: {
        id: asDocumentId("doc_daily"),
        title: "2026-12-09",
        kind: "outline",
        spaceId: SPC_ID,
        dailyDate: "2026-12-09",
        tags: [],
      },
      bindings: [],
    };

    const screen = await renderMobileScreen(
      <TaskDetailSheet
        task={taskWithProvenance}
        sourceDocTitle="Original Research Clip"
        visible
        onClose={() => undefined}
        onToggleDone={() => undefined}
        onDeferTomorrow={() => undefined}
        onChangePriority={() => undefined}
        onOpenDocument={(docId) => openedDocIds.push(docId)}
      />,
    );
    activeScreen = screen;

    const sourceLink = screen.getByTestId("task-detail-source-doc-link");
    expect(sourceLink.textContent).toContain(enUS.mirrorNode.openSourceDocLabel);
    expect(sourceLink.textContent).toContain("Original Research Clip");
    await screen.press(sourceLink);
    expect(openedDocIds).toEqual(["doc_clip_source"]);

    const sameDocTask: WorkspaceTaskItem = {
      ...taskWithProvenance,
      node: { ...taskWithProvenance.node, sourceDocId: asDocumentId("doc_daily") },
    };
    await screen.unmount();
    activeScreen = await renderMobileScreen(
      <TaskDetailSheet
        task={sameDocTask}
        visible
        onClose={() => undefined}
        onToggleDone={() => undefined}
        onDeferTomorrow={() => undefined}
        onChangePriority={() => undefined}
        onOpenDocument={() => undefined}
      />,
    );
    expect(activeScreen.queryByTestId("task-detail-source-doc-link")).toBeNull();
  });

  test("toMobileCanvasInitMessage omits anchorKind='document' highlights so native bridge payload validates", () => {
    const doc: DocumentRecord = {
      id: asDocumentId("doc_bridge"),
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      kind: "article",
      visibility: "user",
      title: "Bridge Doc",
      slug: "bridge-doc",
      dailyDate: null,
      excerpt: "",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      contentMarkdown: "Sample prose",
      contentText: "Sample prose",
    };
    const highlights: readonly DocumentHighlight[] = [
      {
        id: asHighlightId("hl_doc"),
        workspaceId: WS_ID,
        documentId: doc.id,
        anchorKind: "document",
        quote: "",
        prefixContext: "",
        suffixContext: "",
        color: "blue",
        noteMarkdown: "Document discussion",
        bindingId: null,
        status: "open",
        resolvedAt: null,
        resolvedByType: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: asHighlightId("hl_quote"),
        workspaceId: WS_ID,
        documentId: doc.id,
        anchorKind: "quote",
        quote: "Sample",
        prefixContext: "",
        suffixContext: "",
        color: "amber",
        noteMarkdown: "",
        bindingId: null,
        status: "open",
        resolvedAt: null,
        resolvedByType: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const theme = buildMobileTheme({ preference: "light" });
    const msg = toMobileCanvasInitMessage({
      document: doc,
      theme: buildThemePayloadFromMobileTheme(theme),
      mode: "read",
      highlights,
    });
    expect(msg.highlights.map((h) => h.id)).toEqual(["hl_quote"]);
    const parsed = parseMobileHostMessage(JSON.stringify(msg));
    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe("init");
  });
});
