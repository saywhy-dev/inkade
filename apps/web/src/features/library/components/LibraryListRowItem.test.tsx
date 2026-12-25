import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { useAppNavigation } from "../../shell/navigation.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { formatLibraryCompactDate, presentLibraryCard } from "../document-presenters.ts";
import type { LibraryDisplayOptions } from "../types.ts";
import { LibraryListRowItem } from "./LibraryListRowItem.tsx";

const SPACE: Space = {
  id: asSpaceId("spc_touch"),
  workspaceId: asWorkspaceId("ws_touch"),
  parentId: null,
  name: "Research",
  slug: "research",
  icon: "atom",
  color: "#6366f1",
  sortOrder: 0,
  archivedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  defaultKind: null,
  guidanceDocId: null,
};

const DOC: DocumentSummary = {
  id: asDocumentId("doc_touch_pill"),
  workspaceId: asWorkspaceId("ws_touch"),
  spaceId: SPACE.id,
  kind: "article",
  title: "Inline library row",
  slug: "inline-library-row",
  dailyDate: null,
  excerpt: "Row excerpt",
  version: 2,
  trashedAt: null,
  properties: null,
  tags: ["architecture"],
  pinned: false,
  unreadAgentUpdate: false,
  lastEditedByType: "human",
  updatedAt: "2026-12-09T10:00:00.000Z",
  createdAt: "2026-12-09T09:00:00.000Z",
  visibility: "user",
  trustTier: "owner_authored",
  ownerAttestedAt: null,
  ownerAttestedBy: null,
  ownerAttestedHash: null,
  triage: null,
  icon: null,
  docStatus: null,
  sourceUrl: null,
  sourceMeta: null,
  trashGeneration: null,
};

const DISPLAY_OPTIONS: LibraryDisplayOptions = {
  showExcerpt: true,
  showTags: true,
  showAdeBadge: true,
  showProperties: true,
  showEmptyDailies: false,
  density: "comfortable",
};

const CONTEXT_ITEMS = [
  { kind: "item", id: "open", label: "Open", onSelect: () => undefined },
  { kind: "item", id: "trash", label: "Move to Trash", variant: "destructive", onSelect: () => undefined },
] as const;

describe("LibraryListRowItem compact Linear-grade row", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.getState().clearPeekStack();
  });

  it("renders one primary axis with a hover checkbox, no inline space switcher, and a right-click menu", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const card = presentLibraryCard({
      doc: DOC,
      space: SPACE,
      ade: null,
      priorityField: null,
    });
    rendered = await renderWithApp(
      <LibraryListRowItem
        card={card}
        contextMenuItems={[...CONTEXT_ITEMS]}
        displayOptions={DISPLAY_OPTIONS}
        hasAnyBulkSelected={false}
        isBulkSelected={false}
        isCompact={false}
        onSelectRow={() => undefined}
        onToggleSelection={() => undefined}
        rowRef={() => undefined}
        virtualIndex={0}
        virtualStart={0}
      />,
    );

    const container = rendered.container;
    // Row-level property mutations moved into the shared context menu: no inline space dropdown.
    expect(container.querySelector('button[data-touch-expand="true"]')).toBeNull();
    expect(container.textContent).toContain("Inline library row");
    // Single optional excerpt line stays the only secondary row.
    expect(container.querySelector("p")?.textContent).toContain("Row excerpt");
    // Hover-revealed bulk checkbox remains the one leading affordance.
    expect(container.querySelector('[aria-label^="Select "]')).not.toBeNull();
    // Tags + short timestamp surface cleanly, and kind icon stays neutral in both light and dark modes.
    expect(container.textContent).toContain("architecture");
    const kindIcon = container.querySelector('[data-slot="document-kind-icon"]');
    const iconClass = kindIcon?.getAttribute("class") ?? "";
    expect(iconClass).toContain("text-muted-foreground");
    expect(iconClass).toContain("dark:text-muted-foreground");
    expect(iconClass).not.toMatch(/dark:text-(?:amber|indigo|teal)-/);

    const peekBtn = container.querySelector<HTMLElement>('[data-testid="library-list-row-peek-doc_touch_pill"]');
    const peekOverlay = peekBtn?.parentElement;
    expect(peekBtn).not.toBeNull();
    expect(peekBtn?.className).not.toContain("absolute");
    expect(peekBtn?.className).not.toContain("pointer-events-auto");
    expect(peekOverlay?.className).not.toContain("shrink-0");
    expect(peekOverlay?.className).toContain("absolute");
    expect(peekOverlay?.className).not.toContain("bg-gradient-to-l");
    expect(peekOverlay?.className).toContain("pointer-events-none");
    expect(peekOverlay?.className).toContain("opacity-0");
    expect(peekOverlay?.className).toContain("group-hover/row:opacity-100");
    expect(peekOverlay?.className).toContain("group-hover/row:pointer-events-auto");
    expect(peekOverlay?.className).toContain("group-focus-within/row:opacity-100");
    expect(peekOverlay?.className).toContain("[@media(hover:none)]:opacity-100");
  });

  it("D3: hides ADE tag on normal sessions and shows minimal semantic StatusDot only for waiting_input or failed", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const renderWithAde = async (
      ade: { total: number; waitingCount: number; failedCount: number; primaryStatus: "running" | "waiting_input" | "failed" | "completed" },
    ) => {
      await rendered?.unmount();
      const card = presentLibraryCard({ doc: DOC, space: SPACE, ade, priorityField: null });
      rendered = await renderWithApp(
        <LibraryListRowItem
          card={card}
          contextMenuItems={[...CONTEXT_ITEMS]}
          displayOptions={DISPLAY_OPTIONS}
          hasAnyBulkSelected={false}
          isBulkSelected={false}
          isCompact={false}
          onSelectRow={() => undefined}
          onToggleSelection={() => undefined}
          rowRef={() => undefined}
          virtualIndex={0}
          virtualStart={0}
        />,
      );
      return rendered.container;
    };

    const runningContainer = await renderWithAde({
      total: 2,
      waitingCount: 0,
      failedCount: 0,
      primaryStatus: "running",
    });
    expect(runningContainer.querySelector('[data-testid="library-row-ade-attention-dot"]')).toBeNull();
    expect(runningContainer.textContent).not.toContain("2 sessions");

    const waitingContainer = await renderWithAde({
      total: 2,
      waitingCount: 1,
      failedCount: 0,
      primaryStatus: "waiting_input",
    });
    const waitingDot = waitingContainer.querySelector('[data-testid="library-row-ade-attention-dot"]');
    expect(waitingDot?.getAttribute("data-tone")).toBe("warning");
    expect(waitingDot?.getAttribute("role")).toBe("img");
    expect(waitingDot?.getAttribute("aria-label")).toBe("1 waiting");

    const failedContainer = await renderWithAde({
      total: 2,
      waitingCount: 0,
      failedCount: 1,
      primaryStatus: "running",
    });
    const failedDot = failedContainer.querySelector('[data-testid="library-row-ade-attention-dot"]');
    expect(failedDot?.getAttribute("data-tone")).toBe("danger");
    expect(failedDot?.getAttribute("role")).toBe("img");
    expect(failedDot?.getAttribute("aria-label")).toBe("1 failed");

    const bothContainer = await renderWithAde({
      total: 3,
      waitingCount: 1,
      failedCount: 2,
      primaryStatus: "waiting_input",
    });
    const bothDot = bothContainer.querySelector('[data-testid="library-row-ade-attention-dot"]');
    expect(bothDot?.getAttribute("data-tone")).toBe("warning");
    expect(bothDot?.getAttribute("role")).toBe("img");
    expect(bothDot?.getAttribute("aria-label")).toBe("1 waiting · 2 failed");
  });

  it("renders PinIcon for pinned docs, preserves >= / > / -> in excerpts, and formats compact dates", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const pinnedDoc: DocumentSummary = {
      ...DOC,
      pinned: true,
      excerpt: "目标 · 采集延迟 · 1.8s · < 2s · >= 85% · a -> b · x > y",
    };
    const card = presentLibraryCard({
      doc: pinnedDoc,
      space: SPACE,
      ade: null,
      priorityField: null,
    });
    expect(card.excerpt).toBe("目标 · 采集延迟 · 1.8s · < 2s · >= 85% · a -> b · x > y");

    rendered = await renderWithApp(
      <LibraryListRowItem
        card={card}
        contextMenuItems={[...CONTEXT_ITEMS]}
        displayOptions={DISPLAY_OPTIONS}
        hasAnyBulkSelected={false}
        isBulkSelected={false}
        isCompact
        onSelectRow={() => undefined}
        onToggleSelection={() => undefined}
        rowRef={() => undefined}
        virtualIndex={0}
        virtualStart={0}
      />,
    );

    const container = rendered.container;
    expect(container.querySelector('[aria-label="Pinned"]')).not.toBeNull();
    expect(container.querySelector("p")?.textContent).toContain(">= 85%");
    expect(container.querySelector("p")?.textContent).toContain("a -> b");
    expect(container.querySelector("p")?.textContent).toContain("x > y");

    const now = new Date(2026, 11, 11, 18, 30).getTime();
    const sameDayIso = new Date(2026, 11, 11, 9, 5).toISOString();
    const earlierSameYearIso = new Date(2026, 10, 4, 15, 20).toISOString();
    expect(formatLibraryCompactDate(sameDayIso, now, "en-US")).toBe("09:05");
    expect(formatLibraryCompactDate(earlierSameYearIso, now, "en-US")).toBe("11/04");

    const checkboxEl = container.querySelector<HTMLElement>('[aria-label^="Select "]');
    const checkboxWrapper = checkboxEl?.parentElement;
    expect(checkboxWrapper?.className).toContain("opacity-0");
    expect(checkboxWrapper?.className).toContain("group-hover/row:opacity-100");
    expect(checkboxWrapper?.className).toContain("focus-within:opacity-100");
    expect(checkboxWrapper?.className).not.toContain("[@media(hover:none)]:opacity-100");
  });

  it("reveals row checkbox persistently when bulk selection is active", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const card = presentLibraryCard({
      doc: DOC,
      space: SPACE,
      ade: null,
      priorityField: null,
    });
    rendered = await renderWithApp(
      <LibraryListRowItem
        card={card}
        contextMenuItems={[...CONTEXT_ITEMS]}
        displayOptions={DISPLAY_OPTIONS}
        hasAnyBulkSelected
        isBulkSelected
        isCompact={false}
        onSelectRow={() => undefined}
        onToggleSelection={() => undefined}
        rowRef={() => undefined}
        virtualIndex={0}
        virtualStart={0}
      />,
    );

    const checkboxWrapper = rendered.container.querySelector<HTMLElement>('[aria-label^="Select "]')?.parentElement;
    expect(checkboxWrapper?.className).toContain("opacity-100");
  });

  it("range-selects on Shift+Click and opens Side Peek on Alt+Click without navigation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const card = presentLibraryCard({
      doc: DOC,
      space: SPACE,
      ade: null,
      priorityField: null,
    });
    let selectClicks = 0;
    const toggleCalls: Array<{ readonly docId: DocumentId; readonly shiftKey: boolean }> = [];
    let capturedNav: ReturnType<typeof useAppNavigation> | null = null;
    function RowHarness(): React.ReactElement {
      capturedNav = useAppNavigation();
      return (
        <LibraryListRowItem
          card={card}
          contextMenuItems={[...CONTEXT_ITEMS]}
          displayOptions={DISPLAY_OPTIONS}
          hasAnyBulkSelected={false}
          isBulkSelected={false}
          isCompact={false}
          onSelectRow={() => {
            selectClicks += 1;
          }}
          onToggleSelection={(docId, shiftKey) => {
            toggleCalls.push({ docId, shiftKey: Boolean(shiftKey) });
          }}
          rowRef={() => undefined}
          virtualIndex={0}
          virtualStart={0}
        />
      );
    }
    const rootRoute = createRootRoute({ component: RowHarness });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/library"] }),
    });
    rendered = await renderWithApp(<RouterProvider router={router} />);

    const rowBtn = rendered.container.querySelector<HTMLButtonElement>(`button[title="${DOC.title}"]`);
    if (!rowBtn) throw new Error("Expected row button");

    // Shift+Click is the shared range-selection gesture; it never opens SidePeek.
    rowBtn.dispatchEvent(new harness.window.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    expect(toggleCalls).toEqual([{ docId: DOC.id, shiftKey: true }]);
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBeUndefined();
    expect(selectClicks).toBe(0);

    // Alt+Click (or the explicit row-end preview button) opens URL-driven SidePeek.
    rowBtn.dispatchEvent(new harness.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${DOC.id}`,
      { label: "Alt+Click opens URL SidePeek" },
    );
    expect(selectClicks).toBe(0);

    act(() => {
      capturedNav?.closeSidePeek();
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === undefined,
      { label: "closeSidePeek strips peek from URL" },
    );
    rowBtn.dispatchEvent(new harness.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect((router.state.location.search as { readonly peek?: unknown }).peek).toBeUndefined();
    expect(selectClicks).toBe(1);
  });

  it("selects the row from the excerpt or blank area, but not from the checkbox or tag list", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const card = presentLibraryCard({
      doc: DOC,
      space: SPACE,
      ade: null,
      priorityField: null,
    });
    let selectClicks = 0;
    rendered = await renderWithApp(
      <LibraryListRowItem
        card={card}
        contextMenuItems={[...CONTEXT_ITEMS]}
        displayOptions={DISPLAY_OPTIONS}
        hasAnyBulkSelected={false}
        isBulkSelected={false}
        isCompact={false}
        onSelectRow={() => {
          selectClicks += 1;
        }}
        onToggleSelection={() => undefined}
        rowRef={() => undefined}
        virtualIndex={0}
        virtualStart={0}
      />,
    );

    const click = (el: Element | null): void => {
      if (!el) throw new Error("Expected element to click");
      el.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    };
    const container = rendered.container;

    click(container.querySelector("p"));
    expect(selectClicks).toBe(1);

    click(container.querySelector('[data-slot="master-list-row"]'));
    expect(selectClicks).toBe(2);

    click(container.querySelector('[aria-label^="Select "]'));
    expect(selectClicks).toBe(2);

    click(container.querySelector('[data-slot="tag-list"]'));
    expect(selectClicks).toBe(2);
  });
});
