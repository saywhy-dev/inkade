import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, type Space } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { EmbeddedProjectsHeader, ProjectsFilterToolbar } from "./ProjectsToolbar.tsx";

const SPACE: Space = {
  id: asSpaceId("spc_projects"),
  workspaceId: "ws_default" as Space["workspaceId"],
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

describe("Wave 3A Projects toolbar narrow-width compatibility", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("lets full filter toolbar controls shrink and wrap without fixed-width overflow", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    rendered = await renderWithApp(
      <ProjectsFilterToolbar
        includeArchived={false}
        isReadOnly={false}
        onIncludeArchivedChange={() => undefined}
        onOpenCreate={() => undefined}
        onSearchQueryChange={() => undefined}
        onSpaceFilterChange={() => undefined}
        onStatusFilterChange={() => undefined}
        scopedSpaceId={undefined}
        searchQuery=""
        spaceFilter={null}
        spaces={[SPACE]}
        statusFilter="all"
      />,
      { container: harness.container },
    );

    const searchGroup = harness.container
      .querySelector('[data-testid="projects-search-input"]')
      ?.closest('[data-slot="root"]');
    expect(searchGroup?.className).toContain("w-full");
    expect(searchGroup?.className).toContain("min-w-0");
    expect(searchGroup?.className).toContain("sm:w-64");
    const spacePickerTrigger = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="projects-space-filter"]',
    );
    expect(spacePickerTrigger).not.toBeNull();
    expect(spacePickerTrigger?.className).toContain("w-full");
    expect(spacePickerTrigger?.className).toContain("min-w-0");
    const selects = harness.container.querySelectorAll<HTMLButtonElement>('button[role="combobox"]');
    expect(selects.length).toBe(1);
    for (const select of selects) {
      expect(select.className).toContain("w-full");
      expect(select.className).toContain("min-w-0");
    }
    const createButton = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="projects-create-btn"]',
    );
    expect(createButton?.className).toContain("shrink-0");
  });

  it("lets embedded header controls wrap on narrow containers instead of squeezing the search field", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    rendered = await renderWithApp(
      <EmbeddedProjectsHeader
        includeArchived={false}
        isReadOnly={false}
        onIncludeArchivedChange={() => undefined}
        onOpenCreate={() => undefined}
        onSearchQueryChange={() => undefined}
        onStatusFilterChange={() => undefined}
        searchQuery=""
        statusFilter="all"
      />,
      { container: harness.container },
    );

    const header = harness.container.querySelector<HTMLElement>('[data-testid="projects-header"]');
    expect(header?.className).toContain("flex-wrap");
    const controls = header?.firstElementChild;
    expect(controls?.className).toContain("flex-wrap");
    const searchGroup = header
      ?.querySelector('[data-testid="projects-search-input"]')
      ?.closest('[data-slot="root"]');
    expect(searchGroup?.className).toContain("w-full");
    expect(searchGroup?.className).toContain("sm:w-44");
    const select = header?.querySelector<HTMLButtonElement>('button[role="combobox"]');
    expect(select?.className).toContain("w-full");
    expect(select?.className).toContain("sm:w-32");
  });

  it("renders mutually distinct semantic icons for all project status filter options (W2-10)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    rendered = await renderWithApp(
      <ProjectsFilterToolbar
        includeArchived={false}
        isReadOnly={false}
        onIncludeArchivedChange={() => undefined}
        onOpenCreate={() => undefined}
        onSearchQueryChange={() => undefined}
        onSpaceFilterChange={() => undefined}
        onStatusFilterChange={() => undefined}
        scopedSpaceId={undefined}
        searchQuery=""
        spaceFilter={null}
        spaces={[SPACE]}
        statusFilter="all"
      />,
      { container: harness.container },
    );

    const statusTrigger = harness.container.querySelector<HTMLButtonElement>('button[role="combobox"]');
    expect(statusTrigger).not.toBeNull();
    act(() => {
      statusTrigger?.click();
    });

    await waitForCondition(
      () => harness!.document.body.querySelectorAll("[data-project-status-icon]").length === 6,
      { label: "project status icons rendered in filter select popup" },
    );
    const icons = Array.from(
      harness.document.body.querySelectorAll("[data-project-status-icon]"),
    ).map((el) => el.getAttribute("data-project-status-icon"));
    expect(icons).toHaveLength(6);
    expect(new Set(icons).size).toBe(6);
  });
});
