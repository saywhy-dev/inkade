import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { presentLibraryCard } from "../document-presenters.ts";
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
    // Tags + relative timestamp still surface as trailing high-signal meta.
    expect(container.textContent).toContain("architecture");
  });
});
