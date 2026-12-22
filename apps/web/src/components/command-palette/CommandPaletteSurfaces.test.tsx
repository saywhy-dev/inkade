/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  type SearchHit,
} from "@inkade/core";
import { Command } from "@inkade/ui";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { CommandEntryRow } from "./CommandEntryRow.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import {
  CommandPaletteFooter,
  CommandPreviewPane,
} from "./CommandPreviewPane.tsx";
import { CommandSearchHeader } from "./CommandSearchHeader.tsx";
import {
  extractHighlightedEntryId,
  getEntryDocumentTarget,
  type CommandPaletteAction,
  type InternalCommandPaletteEntry,
} from "./command-palette-types.tsx";

const DOC = makeTestDoc({
  id: asDocumentId("doc_palette"),
  title: "Palette Document",
  slug: "palette-document",
  tags: ["alpha"],
});
const SPACE = makeTestSpace({ id: asSpaceId("spc_palette"), name: "Palette Space" });
const HIT: SearchHit = {
  entityType: "document",
  entityId: DOC.id,
  documentId: DOC.id,
  nodeId: null,
  spaceId: SPACE.id,
  kind: "article",
  title: "Hit Title",
  snippet: "A <mark>highlighted</mark> snippet",
  tags: ["alpha"],
  score: 1,
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const ACTION: CommandPaletteAction = {
  id: "action:new",
  label: "New Document",
  description: "Start from scratch",
  shortcut: "⌘N",
  keywords: ["create"],
  alwaysShow: true,
  onSelect: () => {},
};

function makeEntries(): InternalCommandPaletteEntry[] {
  return [
    {
      id: "url:1",
      entryType: "url-clip",
      label: "Clip page",
      urlClip: { url: "https://example.com", label: "Clip example", onClip: () => {} },
    },
    { id: "hit:1", entryType: "hit", label: "Hit", hit: HIT, matchSource: "hybrid" },
    {
      id: "document:1",
      entryType: "document",
      label: "Document",
      document: {
        id: DOC.id,
        title: DOC.title,
        slug: DOC.slug,
        kind: DOC.kind,
        spaceId: DOC.spaceId,
        tags: DOC.tags,
        excerpt: DOC.excerpt,
        updatedAt: DOC.updatedAt,
      },
    },
    { id: "action:1", entryType: "action", label: "Action", action: ACTION },
  ];
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("command palette shared surfaces", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("extracts highlighted ids, resolves document targets and renders highlighted snippets", () => {
    expect(extractHighlightedEntryId("doc:1")).toBe("doc:1");
    expect(extractHighlightedEntryId({ id: "doc:2" })).toBe("doc:2");
    expect(extractHighlightedEntryId({ id: 2 })).toBeNull();
    expect(extractHighlightedEntryId(null)).toBeNull();

    expect(getEntryDocumentTarget(null, "Untitled")).toBeNull();
    expect(getEntryDocumentTarget(makeEntries()[1]!, "Untitled")).toEqual({
      documentId: HIT.documentId!,
      title: "Hit Title",
    });
    expect(getEntryDocumentTarget(makeEntries()[2]!, "Untitled")).toEqual({
      documentId: DOC.id,
      title: "Palette Document",
    });
    expect(getEntryDocumentTarget(makeEntries()[3]!, "Untitled")).toBeNull();
  });

  it("renders each entry row type and forwards select/hover", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const selected: string[] = [];
    const hovered: string[] = [];
    const entries = makeEntries();
    const handle = await renderWithApp(
      <Command>
        {entries.map((entry) => (
          <CommandEntryRow
            entry={entry}
            key={entry.id}
            onHover={(id) => hovered.push(id)}
            onSelect={(next) => selected.push(next.id)}
          />
        ))}
      </Command>,
      { container: harness!.container },
    );
    try {
      const items = harness!.container.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]');
      expect(items.length).toBe(4);
      act(() => {
        items[0]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        items[0]?.click();
        items[2]?.click();
      });
      expect(selected).toContain("url:1");
      expect(selected).toContain("document:1");
      expect(hovered).toContain("url:1");
      expect(harness!.container.textContent).toContain("Clip example");
      expect(harness!.container.textContent).toContain("New Document");
    } finally {
      await handle.unmount();
    }
  });

  it("renders preview bodies for every entry type and footer modes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const entries = makeEntries();
    const handle = await renderWithApp(
      <div>
        {entries.map((entry) => (
          <CommandPreviewPane
            activeEntry={entry}
            docById={new Map([[DOC.id, DOC]])}
            key={entry.id}
            onSelectEntry={() => {}}
            spaceById={new Map([[SPACE.id, SPACE]])}
          />
        ))}
        <CommandPreviewPane
          activeEntry={null}
          docById={new Map()}
          onSelectEntry={() => {}}
          spaceById={new Map()}
        />
        <CommandPaletteFooter hintText="Custom hint" searchMode="hybrid" />
        <CommandPaletteFooter searchMode="keyword" />
      </div>,
      { container: harness!.container },
    );
    try {
      const panes = harness!.container.querySelectorAll('[data-slot="command-preview-pane"]');
      expect(panes.length).toBe(5);
      expect(harness!.container.textContent).toContain("Clip example");
      expect(harness!.container.textContent).toContain("New Document");
      expect(harness!.container.textContent).toContain("Custom hint");
    } finally {
      await handle.unmount();
    }
  });

  it("renders search header chips, scope lock, active filters and fallback warning", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toggledSpaces: string[] = [];
    const toggledTags: string[] = [];
    const cleared: string[] = [];
    const modes: string[] = [];
    const handle = await renderWithApp(
      <Command>
        <CommandSearchHeader
        activeFilters={[{ key: "kind", label: "Article" }]}
        availableTags={["alpha", "beta"]}
        isCommandMode={false}
        onQueryChange={() => {}}
        onSearchModeChange={(mode) => modes.push(mode)}
        onToggleSpace={(id) => toggledSpaces.push(id)}
        onToggleTag={(tag) => toggledTags.push(tag)}
        placeholder="Search"
        query=""
        scopeLockChip={{
          label: "Locked Space",
          color: SPACE.color ?? undefined,
          icon: SPACE.icon ?? undefined,
          onClear: () => cleared.push("yes"),
        }}
        searchMode="hybrid"
        selectedSpaceId={SPACE.id}
        selectedTag="alpha"
        semanticFallbackError="Semantic unavailable"
        spaces={[SPACE]}
        />
      </Command>,
      { container: harness!.container },
    );
    try {
      expect(harness!.container.querySelector('[data-testid="command-scope-lock-pill"]')).not.toBeNull();
      const fallbackWarning = harness!.container.querySelector<HTMLElement>('[data-testid="command-semantic-fallback-warning"]');
      expect(fallbackWarning).not.toBeNull();
      expect(fallbackWarning?.className).toContain("mx-3");
      expect(fallbackWarning?.className).toContain("rounded-md");
      expect(fallbackWarning?.className).not.toContain("rounded-none");
      expect(fallbackWarning?.textContent).toContain("Something went wrong");
      expect(fallbackWarning?.querySelector("details")?.open).toBe(false);
      expect(fallbackWarning?.querySelector("details")?.textContent).toContain("Semantic unavailable");
      expect(harness!.container.textContent).toContain("Article");
      const spaceChip = harness!.container.querySelector<HTMLButtonElement>(
        '[data-testid="command-quick-filter-chips"] button[aria-pressed="true"]',
      );
      click(spaceChip);
      expect(toggledSpaces).toEqual([SPACE.id]);
      const tagChip = [...harness!.container.querySelectorAll<HTMLButtonElement>(
        '[data-testid="command-quick-filter-chips"] button',
      )].find((button) => button.textContent?.includes("beta"));
      click(tagChip);
      expect(toggledTags).toEqual(["beta"]);
      click(
        harness!.container.querySelector<HTMLButtonElement>(
          '[aria-label="Clear Space scope lock"]',
        ),
      );
      expect(cleared).toEqual(["yes"]);
      const modeButton = [...harness!.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.includes("Hybrid"),
      );
      click(modeButton);
      expect(modes).toEqual(["keyword"]);
    } finally {
      await handle.unmount();
    }
  });

  it("renders the full palette, selects entries and handles keyboard shortcuts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const opened: boolean[] = [];
    const selectedDocs: string[] = [];
    const selectedHits: string[] = [];
    const splitDocs: string[] = [];
    const peekDocs: string[] = [];
    const dispatched: string[] = [];
    const modes: string[] = [];
    const handle = await renderWithApp(
      <CommandPalette
        actions={[ACTION]}
        availableTags={["alpha"]}
        onBackspaceEmpty={() => {
          opened.push(false);
          return true;
        }}
        onDispatchAde={(docId, title) => dispatched.push(`${docId}:${title}`)}
        onOpenChange={(next) => opened.push(next)}
        onOpenInSidePeek={(docId) => peekDocs.push(docId)}
        onOpenInSplit={(docId) => splitDocs.push(docId)}
        onQueryChange={() => {}}
        onSearchModeChange={(mode) => modes.push(mode)}
        onSelectDocument={(docId) => selectedDocs.push(docId)}
        onSelectHit={(hit) => {
          if (hit.documentId) selectedHits.push(hit.documentId);
        }}
        onTabAction={() => true}
        onToggleTag={() => {}}
        open
        query=""
        recentDocuments={[
          {
            id: DOC.id,
            title: DOC.title,
            slug: DOC.slug,
            kind: DOC.kind,
            spaceId: DOC.spaceId,
            tags: DOC.tags,
            excerpt: DOC.excerpt,
            updatedAt: DOC.updatedAt,
          },
        ]}
        searchHits={[HIT]}
        searchMode="hybrid"
        spaces={[SPACE]}
      />,
      { container: harness!.container },
    );
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[role="dialog"]'),
        { label: "command dialog" },
      );
      expect(harness!.document.body.textContent).toContain("Palette Document");
      const item = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')][0];
      click(item);
      expect(opened).toContain(false);
      expect(selectedDocs.length + selectedHits.length).toBe(1);

      const key = (init: KeyboardEventInit) => {
        const target = harness!.document.body.querySelector("[cmdk-root]") ?? dialog;
        act(() => {
          target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
        });
      };
      key({ key: "k", metaKey: true, shiftKey: true });
      expect(modes).toEqual(["keyword"]);
      key({ key: "Tab" });
      key({ key: "Backspace" });
      key({ key: "Enter", shiftKey: true });
      key({ key: "Enter", altKey: true });
      key({ key: "Enter", metaKey: true });
      expect(splitDocs.length + dispatched.length).toBeGreaterThan(0);
      expect(peekDocs).toEqual([DOC.id]);
    } finally {
      await handle.unmount();
    }
  });

  it("groups entity hits by type above settings actions, and keeps commands for an explicit > prefix", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const settingsAction: CommandPaletteAction = {
      id: "go-settings-appearance",
      label: "Appearance",
      description: "Theme, skin, and icon pack",
      keywords: ["theme", "appearance"],
      onSelect: () => {},
    };
    const taskHit: SearchHit = {
      ...HIT,
      entityType: "task",
      entityId: "tsk_palette",
      documentId: null,
      title: "Ship the palette",
      tags: [],
    };

    const render = async (query: string): Promise<string[]> => {
      const handle = await renderWithApp(
        <CommandPalette
          actions={[settingsAction]}
          onOpenChange={() => {}}
          onQueryChange={() => {}}
          open
          query={query}
          recentDocuments={[]}
          searchHits={[HIT, taskHit]}
          searchMode="keyword"
        />,
        { container: harness!.container },
      );
      const labels = await waitForCondition(
        () => {
          const groups = [
            ...harness!.document.body.querySelectorAll<HTMLElement>('[data-slot="command-group-label"]'),
          ];
          return groups.length > 0 ? groups.map((group) => group.textContent ?? "") : null;
        },
        { label: "grouped palette entries" },
      );
      await handle.unmount();
      return labels;
    };

    const grouped = await render("hit");
    // Real entities first, grouped by type; the settings action is only a fallback while searching.
    expect(grouped[0]).toBe("Notes");
    expect(grouped[1]).toBe("Tasks");
    expect(grouped).not.toContain("Quick Actions");

    const commandMode = await render(">theme");
    expect(commandMode[0]).toBe("Quick Actions");
  });

  it("pushes a second-level command panel in place, applies the choice, and backs out with Escape", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const opened: boolean[] = [];
    const applied: string[] = [];

    function Harness(): React.ReactElement {
      const [query, setQuery] = useState("");
      const submenuAction: CommandPaletteAction = {
        id: "surface-theme-submenu",
        label: "Change surface theme…",
        keywords: ["theme"],
        alwaysShow: true,
        onSelect: () => {},
        submenu: [
          { id: "surface-light", label: "Switch to Light", onSelect: () => applied.push("light") },
          { id: "surface-dark", label: "Switch to Dark", onSelect: () => applied.push("dark") },
        ],
      };
      return (
        <CommandPalette
          actions={[submenuAction, ACTION]}
          onOpenChange={(next) => opened.push(next)}
          onQueryChange={setQuery}
          open
          query={query}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness!.container });
    try {
      await waitForCondition(() => harness!.document.body.querySelector('[role="dialog"]'), {
        label: "command dialog",
      });
      expect(harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]')).toBeNull();

      const rootItem = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Change surface theme"),
      );
      click(rootItem);
      const subPanelBar = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="command-subpanel-bar"]'),
        { label: "sub panel bar" },
      );
      expect(subPanelBar.textContent).toContain("Change surface theme");
      expect(subPanelBar.textContent).not.toContain("← back");
      // Sub-panel hides parent search-mode toggle and split hint, updates placeholder, and focuses input.
      const subInput = harness!.document.body.querySelector<HTMLInputElement>("[cmdk-input]");
      expect(subInput?.getAttribute("placeholder")).toBe("Filter Change surface theme…");
      expect(harness!.document.activeElement).toBe(subInput);
      expect(harness!.document.body.textContent).not.toContain("⌘⇧K");
      expect(harness!.document.body.textContent).not.toContain("⇧⏎");
      // The palette stays open and swaps the list instead of navigating away.
      expect(opened).toEqual([]);
      expect(harness!.document.body.textContent).toContain("Switch to Dark");
      expect(harness!.document.body.textContent).not.toContain("New Document");

      const subItem = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Switch to Dark"),
      );
      click(subItem);
      expect(applied).toEqual(["dark"]);
      expect(opened).toContain(false);
    } finally {
      await handle.unmount();
    }
  });

  it("renders active checkmarks in sub-panels and returns via ArrowLeft on empty query", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};

    function Harness(): React.ReactElement {
      const [query, setQuery] = useState("theme");
      const submenuAction: CommandPaletteAction = {
        id: "surface-theme-submenu",
        label: "Change surface theme…",
        alwaysShow: true,
        onSelect: () => {},
        submenu: [
          { id: "surface-light", label: "Switch to Light", active: true, onSelect: () => {} },
          { id: "surface-dark", label: "Switch to Dark", onSelect: () => {} },
        ],
      };
      return (
        <CommandPalette
          actions={[submenuAction]}
          onOpenChange={() => {}}
          onQueryChange={setQuery}
          open
          query={query}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness!.container });
    try {
      await waitForCondition(() => harness!.document.body.querySelector('[role="dialog"]'), {
        label: "command dialog",
      });
      const rootItem = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Change surface theme"),
      );
      click(rootItem);
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]'),
        { label: "sub panel bar" },
      );
      const input = harness!.document.body.querySelector<HTMLInputElement>("[cmdk-input]");
      expect(input?.value).toBe("");
      expect(harness!.document.body.querySelector('[data-testid="command-entry-active-check"]')).not.toBeNull();

      const target = harness!.document.body.querySelector("[cmdk-root]")!;
      act(() => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
      });
      expect(harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("returns from a second-level panel with the in-panel back button", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const opened: boolean[] = [];

    function Harness(): React.ReactElement {
      const [query, setQuery] = useState("");
      const submenuAction: CommandPaletteAction = {
        id: "switch-skin-submenu",
        label: "Change interface skin…",
        alwaysShow: true,
        onSelect: () => {},
        submenu: [{ id: "skin-linear", label: "Linear Skin", onSelect: () => {} }],
      };
      return (
        <CommandPalette
          actions={[submenuAction]}
          onOpenChange={(next) => opened.push(next)}
          onQueryChange={setQuery}
          open
          query={query}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness!.container });
    try {
      await waitForCondition(() => harness!.document.body.querySelector('[role="dialog"]'), {
        label: "command dialog",
      });
      const rootItem = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Change interface skin"),
      );
      click(rootItem);
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]'),
        { label: "sub panel bar" },
      );

      const backButton = harness!.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="command-subpanel-back"]',
      );
      click(backButton);
      expect(harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]')).toBeNull();
      expect(harness!.document.body.textContent).toContain("Change interface skin");
      // Backing out never closes the palette.
      expect(opened).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });

  it("shows the loading skeleton and empty state", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const handle = await renderWithApp(
      <div>
        <CommandPalette
          loading
          onOpenChange={() => {}}
          onQueryChange={() => {}}
          open
          query=""
        />
      </div>,
      { container: harness!.container },
    );
    try {
      expect(harness!.document.body.textContent).toContain("Search");
      expect(harness!.document.body.querySelector('[aria-busy="true"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }

    harness.reset();
    const handleEmpty = await renderWithApp(
      <CommandPalette onOpenChange={() => {}} onQueryChange={() => {}} open query="" />,
      { container: harness!.container },
    );
    try {
      expect(harness!.document.body.textContent).toContain("No matching results");
    } finally {
      await handleEmpty.unmount();
    }
  });

  it("renders active scope and clear-filters action in empty state and passes resolveTagColor to preview card", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    let clearedCount = 0;
    const handle = await renderWithApp(
      <CommandPalette
        activeFilters={[{ key: "tag:alpha", label: "#alpha" }]}
        onClearQueryAndFilters={() => {
          clearedCount += 1;
        }}
        onOpenChange={() => {}}
        onQueryChange={() => {}}
        open
        query="nonexistent"
        scopeLockChip={{ label: "Space: Lab", onClear: () => {} }}
      />,
      { container: harness!.container },
    );
    try {
      const scope = harness!.document.body.querySelector('[data-testid="command-empty-scope"]');
      expect(scope?.textContent).toContain("Space: Lab");
      expect(scope?.textContent).toContain("#alpha");
      const clearBtn = harness!.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="command-empty-clear-filters"]',
      );
      expect(clearBtn).not.toBeNull();
      click(clearBtn);
      expect(clearedCount).toBe(1);
    } finally {
      await handle.unmount();
    }

    harness.reset();
    const resolvedTags: string[] = [];
    const entries = makeEntries();
    const handlePreview = await renderWithApp(
      <CommandPreviewPane
        activeEntry={entries[2]!}
        docById={new Map([[DOC.id, DOC]])}
        onSelectEntry={() => {}}
        resolveTagColor={(tag) => {
          resolvedTags.push(tag);
          return "violet";
        }}
        spaceById={new Map([[SPACE.id, SPACE]])}
      />,
      { container: harness!.container },
    );
    try {
      expect(resolvedTags).toContain("alpha");
    } finally {
      await handlePreview.unmount();
    }
  });

  it("highlights the active submenu item on pushSubPanel and ignores stationary cursor mouseover until pointer moves", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};

    function Harness({ activeId }: { readonly activeId: "light" | "dark" }): React.ReactElement {
      const [query, setQuery] = useState("");
      const submenuAction: CommandPaletteAction = {
        id: "surface-theme-submenu",
        label: "Change surface theme…",
        alwaysShow: true,
        onSelect: () => {},
        submenu: [
          { id: "surface-light", label: "Switch to Light", active: activeId === "light", onSelect: () => {} },
          { id: "surface-dark", label: "Switch to Dark", active: activeId === "dark", onSelect: () => {} },
        ],
      };
      return (
        <CommandPalette
          actions={[submenuAction]}
          onOpenChange={() => {}}
          onQueryChange={setQuery}
          open
          query={query}
        />
      );
    }

    // 1. Active 2nd item ("Switch to Dark") receives initial highlight instead of 1st item.
    const handleDark = await renderWithApp(<Harness activeId="dark" />, { container: harness!.container });
    try {
      await waitForCondition(() => harness!.document.body.querySelector('[role="dialog"]'), {
        label: "command dialog dark",
      });
      const rootItem = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Change surface theme"),
      );
      click(rootItem);
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]'),
        { label: "sub panel bar dark" },
      );
      const darkOption = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Switch to Dark"),
      );
      const lightOption = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Switch to Light"),
      );
      expect(darkOption?.getAttribute("aria-selected")).toBe("true");
      expect(lightOption?.getAttribute("aria-selected")).toBe("false");
    } finally {
      await handleDark.unmount();
    }

    // 2. Active 1st item stays highlighted if stationary mouseover fires at same coordinates, then follows real mouse move.
    harness.reset();
    const handleLight = await renderWithApp(<Harness activeId="light" />, { container: harness!.container });
    try {
      await waitForCondition(() => harness!.document.body.querySelector('[role="dialog"]'), {
        label: "command dialog light",
      });
      const rootItem = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Change surface theme"),
      )!;
      act(() => {
        rootItem.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 100, clientY: 120 }));
        rootItem.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
      });
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="command-subpanel-bar"]'),
        { label: "sub panel bar light" },
      );
      const lightOption = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Switch to Light"),
      )!;
      const darkOption = [...harness!.document.body.querySelectorAll<HTMLElement>('[cmdk-item], [role="option"]')].find(
        (item) => item.textContent?.includes("Switch to Dark"),
      )!;
      expect(lightOption.getAttribute("aria-selected")).toBe("true");

      // Stationary pointer shift (same coordinates 100, 120) must not steal highlight to row 2.
      act(() => {
        darkOption.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100, clientY: 120 }));
        darkOption.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 100, clientY: 120 }));
      });
      expect(lightOption.getAttribute("aria-selected")).toBe("true");
      expect(darkOption.getAttribute("aria-selected")).toBe("false");

      // Real mouse movement (> 2px) restores hover highlighting onto row 2.
      act(() => {
        darkOption.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, clientX: 100, clientY: 120 }));
        darkOption.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100, clientY: 220 }));
      });
      act(() => {
        darkOption.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 100, clientY: 220 }));
      });
      expect(darkOption.getAttribute("aria-selected")).toBe("true");
    } finally {
      await handleLight.unmount();
    }
  });
});
