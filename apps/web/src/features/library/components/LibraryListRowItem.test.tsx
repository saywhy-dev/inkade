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
  tags: [],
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

const TOUCH_EXPAND_TOKENS = [
  "[--inkade-touch-expand-block-pad:2px]",
  "[--inkade-touch-expand-inline-pad:2px]",
];

describe("LibraryListRowItem space pill touch target", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("expands the 69x21 space pill to a 24px+ hit box bounded by its own slot and pad", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const card = presentLibraryCard({
      doc: DOC,
      space: SPACE,
      ade: null,
      priorityField: null,
    });
    rendered = await renderWithApp(
      <LibraryListRowItem
        activeSpaces={[SPACE]}
        card={card}
        displayOptions={DISPLAY_OPTIONS}
        hasAnyBulkSelected={false}
        isBulkSelected={false}
        isCompact={false}
        isLgUp
        isSplitActive={false}
        kindLabel="Article"
        onMoveSpace={() => undefined}
        onSelectRow={() => undefined}
        onTogglePin={() => undefined}
        onToggleSelection={() => undefined}
        onToggleSplit={() => undefined}
        rowRef={() => undefined}
        selectedDocId={null}
        virtualIndex={0}
        virtualStart={0}
      />,
    );

    const pill = rendered.container.querySelector<HTMLButtonElement>(
      'button[data-touch-expand="true"][title]',
    );
    expect(pill).not.toBeNull();
    const cluster = pill?.parentElement;
    expect(cluster).not.toBeNull();
    for (const token of TOUCH_EXPAND_TOKENS) {
      expect(cluster?.className).toContain(token);
    }
    // The rendered box itself also reaches the 24px minimum on touch/mobile, so a direct size
    // probe (not only a hit-area probe) sees a compliant target.
    expect(pill?.className).toContain("max-md:min-h-6");
    expect(pill?.className).toContain("pointer-coarse:min-h-6");
  });
});
