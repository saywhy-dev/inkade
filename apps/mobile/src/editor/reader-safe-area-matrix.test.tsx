import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentAsset } from "@inkade/core";
import {
  ensureRnModuleMocks,
  resetRnMocks,
  type MockSafeAreaInsets,
} from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import type { DocumentPdfStudyState } from "./useDocumentPdfStudy.ts";

let DocumentReadHeader: typeof import("./DocumentReaderChrome.tsx").DocumentReadHeader;
let DocumentMetadataStrip: typeof import("./DocumentReaderChrome.tsx").DocumentMetadataStrip;
let DocumentReaderFloatingBar: typeof import("./DocumentReaderFloatingBar.tsx").DocumentReaderFloatingBar;
let DocumentCollapsedTopReveal: typeof import("./DocumentDetailChromeOverlay.tsx").DocumentCollapsedTopReveal;
let DocumentPdfStudyView: typeof import("./DocumentPdfStudyView.tsx").DocumentPdfStudyView;
let DocumentInNoteFindBar: typeof import("./DocumentInNoteFindBar.tsx").DocumentInNoteFindBar;
let DocumentSelectionActionBar: typeof import("./DocumentSelectionActionBar.tsx").DocumentSelectionActionBar;
let DocumentEditHeader: typeof import("./DocumentEditChrome.tsx").DocumentEditHeader;
let OutlineZoomBreadcrumbStrip: typeof import("./DocumentEditChrome.tsx").OutlineZoomBreadcrumbStrip;
let activeScreen: RenderedMobileScreen | null = null;

interface InsetsCase {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly insets: MockSafeAreaInsets;
}

const INSET_CASES: readonly InsetsCase[] = [
  {
    label: "portrait-ios-notch",
    width: 390,
    height: 844,
    insets: { top: 47, bottom: 34, left: 0, right: 0 },
  },
  {
    label: "landscape-ios-notch",
    width: 844,
    height: 390,
    insets: { top: 0, bottom: 21, left: 47, right: 47 },
  },
  {
    label: "portrait-android-tall-cutout",
    width: 412,
    height: 915,
    insets: { top: 56, bottom: 48, left: 0, right: 0 },
  },
  {
    label: "landscape-android-asymmetric",
    width: 915,
    height: 412,
    insets: { top: 24, bottom: 24, left: 56, right: 16 },
  },
];

function readStyle(el: Element | null): Record<string, unknown> {
  const raw = el?.getAttribute("data-style");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function readHitSlop(el: Element | null): { top: number; bottom: number; left: number; right: number } {
  const raw = el?.getAttribute("data-hit-slop");
  if (!raw) return { top: 0, bottom: 0, left: 0, right: 0 };
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed === "number") {
    return { top: parsed, bottom: parsed, left: parsed, right: parsed };
  }
  if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    return {
      top: typeof obj.top === "number" ? obj.top : 0,
      bottom: typeof obj.bottom === "number" ? obj.bottom : 0,
      left: typeof obj.left === "number" ? obj.left : 0,
      right: typeof obj.right === "number" ? obj.right : 0,
    };
  }
  return { top: 0, bottom: 0, left: 0, right: 0 };
}

function resolvePaddingEdge(
  style: Record<string, unknown>,
  side: "Top" | "Bottom" | "Left" | "Right",
): number {
  const explicit = style[`padding${side}`];
  if (typeof explicit === "number") return explicit;
  const axis = side === "Left" || side === "Right" ? style.paddingHorizontal : style.paddingVertical;
  if (typeof axis === "number") return axis;
  return typeof style.padding === "number" ? style.padding : 0;
}

function resolveMarginEdge(
  style: Record<string, unknown>,
  side: "Top" | "Bottom" | "Left" | "Right",
): number {
  const explicit = style[`margin${side}`];
  if (typeof explicit === "number") return explicit;
  const axis = side === "Left" || side === "Right" ? style.marginHorizontal : style.marginVertical;
  if (typeof axis === "number") return axis;
  return typeof style.margin === "number" ? style.margin : 0;
}

function assertMinHitTarget(el: Element, label: string): void {
  const style = readStyle(el);
  const slop = readHitSlop(el);
  const baseW =
    typeof style.width === "number"
      ? style.width
      : typeof style.minWidth === "number"
        ? style.minWidth
        : 0;
  const baseH =
    typeof style.height === "number"
      ? style.height
      : typeof style.minHeight === "number"
        ? style.minHeight
        : 0;
  expect(baseW + slop.left + slop.right, `${label} width`).toBeGreaterThanOrEqual(44);
  expect(baseH + slop.top + slop.bottom, `${label} height`).toBeGreaterThanOrEqual(44);
}

function makePdfStudyState(): DocumentPdfStudyState {
  const asset: DocumentAsset = {
    id: "ast_safe_1" as DocumentAsset["id"],
    workspaceId: asWorkspaceId("ws_1"),
    attachmentId: "att_1" as DocumentAsset["attachmentId"],
    companionDocumentId: asDocumentId("doc_1"),
    assetKind: "pdf",
    filename: "safe.pdf",
    mimeType: "application/pdf",
    byteSize: 2048,
    pageCount: 5,
    annotations: [
      {
        id: "ann_1",
        page: 2,
        rects: [],
        quote: "Safe area quote",
        color: "amber",
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    extractedPages: [{ page: 2, text: "Page two content" }],
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
  return {
    hasAsset: true,
    asset,
    activeView: "pdf",
    setActiveView: () => {},
    isLoading: false,
    isError: false,
    refetchAsset: () => {},
    currentPage: 2,
    pageCount: 5,
    setPage: () => {},
    currentPageText: "Page two content",
    pageAnnotations: asset.annotations,
    canPrevPage: true,
    canNextPage: true,
    prevPage: () => {},
    nextPage: () => {},
    zoomScale: 1,
    canZoomIn: true,
    canZoomOut: true,
    zoomIn: () => {},
    zoomOut: () => {},
    distillingPage: null,
    distillErrorPage: null,
    distillCurrentPage: () => Promise.resolve(null),
    creatingAnnotation: false,
    createHighlight: () => Promise.resolve(true),
    deletingAnnotationId: null,
    deleteHighlight: () => Promise.resolve(true),
  };
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ DocumentReadHeader, DocumentMetadataStrip } = await import("./DocumentReaderChrome.tsx"));
  ({ DocumentReaderFloatingBar } = await import("./DocumentReaderFloatingBar.tsx"));
  ({ DocumentCollapsedTopReveal } = await import("./DocumentDetailChromeOverlay.tsx"));
  ({ DocumentPdfStudyView } = await import("./DocumentPdfStudyView.tsx"));
  ({ DocumentInNoteFindBar } = await import("./DocumentInNoteFindBar.tsx"));
  ({ DocumentSelectionActionBar } = await import("./DocumentSelectionActionBar.tsx"));
  ({ DocumentEditHeader, OutlineZoomBreadcrumbStrip } = await import("./DocumentEditChrome.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  resetRnMocks();
});

describe("Mobile reader safe-area & 44dp hit-target matrix (#19)", () => {
  for (const tc of INSET_CASES) {
    test(`${tc.label}: header, floating dock, find bar, selection bar, edit chrome, and reveal zone stay inside safe area`, async () => {
      let revealed = 0;
      let backCount = 0;

      const screen = await renderMobileScreen(
        <>
          <DocumentReadHeader
            completedTasks={1}
            totalTasks={3}
            onBack={() => {
              backCount += 1;
            }}
            onPressTaskRing={() => {}}
            onOpenFind={() => {}}
            onEnterEdit={() => {}}
            onOpenMore={() => {}}
          />
          <DocumentMetadataStrip
            title="Reader title"
            space={{
              id: asSpaceId("spc_1"),
              workspaceId: asWorkspaceId("ws_1"),
              parentId: null,
              name: "Research",
              slug: "research",
              color: "blue",
              icon: null,
              defaultKind: null,
              guidanceDocId: null,
              sortOrder: 0,
              archivedAt: null,
              createdAt: "2026-12-20T00:00:00.000Z",
              updatedAt: "2026-12-20T00:00:00.000Z",
            }}
            kind="article"
            tagCount={2}
            onPress={() => {}}
          />
          <DocumentReaderFloatingBar
            visible
            annotationsCount={2}
            progress={0.4}
            onOpenToc={() => {}}
            onOpenRelations={() => {}}
            onOpenTypography={() => {}}
            onOpenMore={() => {}}
          />
          <DocumentCollapsedTopReveal
            visible
            statusBarHeight={Math.max(tc.insets.top, 24)}
            surfaceBg="#ffffff"
            onReveal={() => {
              revealed += 1;
            }}
          />
          <DocumentInNoteFindBar
            query="safe"
            currentMatch={1}
            totalMatches={2}
            onChangeQuery={() => {}}
            onStepPrev={() => {}}
            onStepNext={() => {}}
            onClose={() => {}}
          />
          <DocumentSelectionActionBar
            quote="Selected excerpt"
            onHighlightAndNote={() => {}}
            onCopyQuote={() => {}}
            onCreateTask={() => {}}
          />
          <DocumentEditHeader
            title="Edit"
            canUndo
            canRedo
            syncLabel="Synced"
            onDone={() => {}}
            onUndo={() => {}}
            onRedo={() => {}}
            onOpenMore={() => {}}
          />
          <OutlineZoomBreadcrumbStrip
            items={[
              { id: "__root__", label: "Root" },
              { id: "nod_1", label: "Branch" },
            ]}
            onSelectCrumb={() => {}}
          />
        </>,
        { safeAreaInsets: tc.insets, windowMetrics: { width: tc.width, height: tc.height } },
      );
      activeScreen = screen;

      // Read header clears top, left, and right safe areas; back button must not pull into a
      // horizontal landscape cutout via negative marginLeft.
      const readHeaderStyle = readStyle(screen.getByTestId("doc-read-header"));
      expect(resolvePaddingEdge(readHeaderStyle, "Top")).toBeGreaterThanOrEqual(tc.insets.top);
      expect(resolvePaddingEdge(readHeaderStyle, "Left")).toBeGreaterThanOrEqual(tc.insets.left);
      expect(resolvePaddingEdge(readHeaderStyle, "Right")).toBeGreaterThanOrEqual(tc.insets.right);
      const backBtnStyle = readStyle(screen.getByTestId("doc-header-back-btn"));
      if (tc.insets.left > 0) {
        expect(resolveMarginEdge(backBtnStyle, "Left")).toBeGreaterThanOrEqual(0);
      }

      // Edit header clears top, left, and right safe areas; leading actions must not pull into cutout.
      const editHeaderStyle = readStyle(screen.getByTestId("doc-edit-header"));
      expect(resolvePaddingEdge(editHeaderStyle, "Top")).toBeGreaterThanOrEqual(tc.insets.top);
      expect(resolvePaddingEdge(editHeaderStyle, "Left")).toBeGreaterThanOrEqual(tc.insets.left);
      expect(resolvePaddingEdge(editHeaderStyle, "Right")).toBeGreaterThanOrEqual(tc.insets.right);
      const editLeadingStyle = readStyle(screen.getByTestId("doc-edit-leading-actions"));
      if (tc.insets.left > 0) {
        expect(resolveMarginEdge(editLeadingStyle, "Left")).toBeGreaterThanOrEqual(0);
      }

      // Reader floating bar clears bottom, left, and right safe areas.
      const dockStyle = readStyle(screen.getByTestId("doc-reader-dock-wrap"));
      expect(resolvePaddingEdge(dockStyle, "Bottom")).toBeGreaterThanOrEqual(tc.insets.bottom);
      expect(resolvePaddingEdge(dockStyle, "Left")).toBeGreaterThanOrEqual(tc.insets.left);
      expect(resolvePaddingEdge(dockStyle, "Right")).toBeGreaterThanOrEqual(tc.insets.right);

      // Find bar clears bottom, left, and right safe areas.
      const findStyle = readStyle(screen.getByTestId("doc-in-note-find-bar"));
      expect(resolveMarginEdge(findStyle, "Bottom")).toBeGreaterThanOrEqual(tc.insets.bottom);
      expect(resolveMarginEdge(findStyle, "Left")).toBeGreaterThanOrEqual(tc.insets.left);
      expect(resolveMarginEdge(findStyle, "Right")).toBeGreaterThanOrEqual(tc.insets.right);

      // Selection bar clears bottom, left, and right safe areas.
      const selBarWrapStyle = readStyle(screen.getByTestId("doc-selection-action-bar").parentElement);
      expect(resolvePaddingEdge(selBarWrapStyle, "Bottom")).toBeGreaterThanOrEqual(tc.insets.bottom);
      expect(resolvePaddingEdge(selBarWrapStyle, "Left")).toBeGreaterThanOrEqual(tc.insets.left);
      expect(resolvePaddingEdge(selBarWrapStyle, "Right")).toBeGreaterThanOrEqual(tc.insets.right);

      // Collapsed top reveal zone sits strictly below statusBarHeight and stays >=44dp tall.
      const revealZone = screen.getByTestId("doc-chrome-reveal-zone");
      const revealStyle = readStyle(revealZone);
      const expectedStatusH = Math.max(tc.insets.top, 24);
      expect(resolveMarginEdge(revealStyle, "Top")).toBeGreaterThanOrEqual(expectedStatusH);
      expect(
        typeof revealStyle.minHeight === "number" ? revealStyle.minHeight : 0,
      ).toBeGreaterThanOrEqual(44);

      // Verify hit targets on reader controls & clickable callbacks.
      assertMinHitTarget(screen.getByTestId("doc-header-back-btn"), "back");
      assertMinHitTarget(screen.getByTestId("doc-header-find-btn"), "find");
      assertMinHitTarget(screen.getByTestId("doc-header-edit-btn"), "edit");
      assertMinHitTarget(screen.getByTestId("doc-header-more-capsule-btn"), "more-capsule");
      assertMinHitTarget(screen.getByTestId("doc-meta-pill"), "meta-pill");
      assertMinHitTarget(screen.getByTestId("doc-edit-done-btn"), "done");
      assertMinHitTarget(screen.getByTestId("doc-reader-toc-btn"), "toc");
      assertMinHitTarget(screen.getByTestId("doc-reader-typography-btn"), "typography");
      assertMinHitTarget(screen.getByTestId("doc-reader-relations-btn"), "relations");
      assertMinHitTarget(screen.getByTestId("doc-header-more-btn"), "more");

      await screen.press(screen.getByTestId("doc-header-back-btn"));
      await screen.press(revealZone);
      expect(backCount).toBe(1);
      expect(revealed).toBe(1);
    });
  }

  test("PDF study toolbar, swatch, and delete controls enforce >=44dp hit targets and landscape horizontal safe insets", async () => {
    const screen = await renderMobileScreen(
      <DocumentPdfStudyView study={makePdfStudyState()} />,
      {
        safeAreaInsets: { top: 0, bottom: 21, left: 47, right: 47 },
        windowMetrics: { width: 844, height: 390 },
      },
    );
    activeScreen = screen;

    await screen.press(screen.getByTestId("doc-pdf-highlight-trigger-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-pdf-highlight-popover"));

    assertMinHitTarget(screen.getByTestId("doc-pdf-prev-page-btn"), "pdf-prev");
    assertMinHitTarget(screen.getByTestId("doc-pdf-next-page-btn"), "pdf-next");
    assertMinHitTarget(screen.getByTestId("doc-pdf-zoom-out-btn"), "pdf-zoom-out");
    assertMinHitTarget(screen.getByTestId("doc-pdf-zoom-in-btn"), "pdf-zoom-in");
    assertMinHitTarget(screen.getByTestId("doc-pdf-highlight-color-amber"), "pdf-swatch");
    assertMinHitTarget(screen.getByTestId("doc-pdf-annotation-delete-ann_1"), "pdf-delete");

    const prevBtnToolbarStyle = readStyle(
      screen.getByTestId("doc-pdf-prev-page-btn").parentElement?.parentElement ?? null,
    );
    expect(resolvePaddingEdge(prevBtnToolbarStyle, "Left")).toBeGreaterThanOrEqual(47);
    expect(resolvePaddingEdge(prevBtnToolbarStyle, "Right")).toBeGreaterThanOrEqual(47);

    const bottomBarStyle = readStyle(screen.getByTestId("doc-pdf-distill-btn").parentElement);
    expect(resolvePaddingEdge(bottomBarStyle, "Bottom")).toBeGreaterThanOrEqual(21);
    expect(resolvePaddingEdge(bottomBarStyle, "Left")).toBeGreaterThanOrEqual(47);
    expect(resolvePaddingEdge(bottomBarStyle, "Right")).toBeGreaterThanOrEqual(47);
  });
});
