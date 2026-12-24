import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSavedViewId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  DEFAULT_USER_PREFERENCES,
  normalizePrimaryNavOrder,
  type PrimaryNavItemId,
  type SavedView,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactElement } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { SidebarCustomizePopover } from "./SidebarCustomizePopover.tsx";
import { SidebarNavLink, useWorkspacePermissionLabels } from "./SidebarNavLink.tsx";
import { SidebarPrimaryNavSection } from "./SidebarPrimaryNavSection.tsx";
import { SidebarSpacesAndPinnedSection } from "./SidebarSpacesAndPinnedSection.tsx";
import { SpaceTreeChildren } from "./space-tree/space-tree-row.tsx";
import { SidebarViewsAndTagsSection } from "./SidebarTagTree.tsx";
import { SidebarWorkspaceMenu } from "./SidebarWorkspaceMenu.tsx";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";

const SPACE = makeTestSpace({ id: asSpaceId("spc_sidebar"), name: "Sidebar Space", color: "indigo", icon: "book" });
const DOC = makeTestDoc({ id: asDocumentId("doc_sidebar"), title: "Pinned Document" });
const VIEW: SavedView = {
  id: asSavedViewId("sv_sidebar"),
  workspaceId: asWorkspaceId("ws_default"),
  targetEntityType: "document",
  name: "Sidebar View",
  icon: "Bookmark",
  color: "rose",
  displayMode: "grid",
  groupByField: null,
  visibleColumns: null,
  columnWidths: null,
  sortRules: null,
  sortOrder: 0,
  filter: { viewMode: "grid" },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function createSidebarRouter(ui: ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const paths = [
    "/daily",
    "/inbox",
    "/tasks",
    "/library",
    "/graph",
    "/search",
    "/trash",
    "/settings",
  ];
  const children = paths.map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  );
  const docRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/docs/$docId",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([...children, docRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function PermissionProbe(): ReactElement {
  const labels = useWorkspacePermissionLabels();
  return <span data-testid="permission-labels">{Object.values(labels).join("|")}</span>;
}

describe("workspace sidebar sections", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("customizes nav visibility, ordering, badge style and resets defaults", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const patches: unknown[] = [];
    const handle = await renderWithApp(
      <SidebarCustomizePopover
        onUpdatePreferences={(patch) => patches.push(patch)}
        sidebarPrefs={DEFAULT_USER_PREFERENCES.sidebar}
      />,
      { container: harness.container },
    );
    try {
      click(harness.container.querySelector('[data-testid="sidebar-customize-trigger"]'));
      const popover = await Promise.resolve(harness.document.body.querySelector('[data-testid="sidebar-customize-popover"]'));
      void popover;
      const items = harness.document.body.querySelectorAll('[data-testid^="sidebar-customize-item-"]');
      expect(items.length).toBeGreaterThan(0);
      const firstVisibilitySelect = items[0]?.querySelector<HTMLElement>('[role="combobox"]');
      expect(firstVisibilitySelect).not.toBeNull();
      const moveDown = items[0]?.querySelector<HTMLButtonElement>('button[aria-label*="down"]');
      click(moveDown);
      expect(patches.length).toBe(1);
      const badgeDot = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Dot",
      );
      click(badgeDot);
      const reset = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Reset",
      );
      click(reset);
      expect(patches.length).toBe(3);
    } finally {
      await handle.unmount();
    }
  });

  it("opens saved views, deletes/publishes them and navigates nested tags", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const opened: string[] = [];
    const deleted: string[] = [];
    const published: string[] = [];
    const selectedTags: string[] = [];
    const toggled: string[] = [];
    const handle = await renderWithApp(
      <SidebarViewsAndTagsSection
        activeLibraryTag="work"
        activeSavedViewId={VIEW.id}
        onDeleteSavedView={(id) => {
          deleted.push(id);
        }}
        onOpenSavedView={(view) => opened.push(view.id)}
        onOpenSavedViewDialog={() => toggled.push("dialog")}
        onPublishSavedView={(view) => published.push(view.id)}
        onSelectTag={(tag) => selectedTags.push(tag)}
        onToggleTagsExpanded={() => toggled.push("tags")}
        onToggleViewsExpanded={() => toggled.push("views")}
        savedViews={[VIEW]}
        tags={Array.from({ length: 10 }, (_, idx) => ({
          tag: idx === 0 ? "work/deep" : `tag-${idx + 1}`,
          count: 10 - idx,
        }))}
        tagsExpanded
        viewsExpanded
      />,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Sidebar View");
      const deleteSavedView = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Delete saved view Sidebar View"]',
      );
      expect(deleteSavedView?.parentElement?.className).toContain("shrink-0");
      expect(deleteSavedView?.parentElement?.className).not.toContain("absolute");
      expect(deleteSavedView?.parentElement?.className).not.toContain("bg-gradient-to-l");
      expect(deleteSavedView?.parentElement?.className).toContain("hidden");
      expect(deleteSavedView?.parentElement?.className).toContain("group-hover:flex");
      click(
        [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === "Sidebar View",
        ),
      );
      expect(opened).toEqual([VIEW.id]);
      click(harness.container.querySelector('button[aria-label="Delete saved view Sidebar View"]'));
      expect(deleted).toEqual([]);
      const confirmDialog = harness.document.body.querySelector<HTMLElement>(
        '[data-testid="sidebar-saved-view-delete-confirm"]',
      );
      if (!confirmDialog) throw new Error("Expected saved view delete confirmation");
      click(
        [...confirmDialog.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === "Delete",
        ),
      );
      expect(deleted).toEqual([VIEW.id]);
      click(harness.container.querySelector('button[aria-label="Publish Digital Garden"]'));
      expect(published).toEqual([VIEW.id]);
      expect(harness.container.querySelectorAll('[data-testid="sidebar-tag-pill"]').length).toBe(8);
      const showAllBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="sidebar-tags-show-all"]',
      );
      expect(showAllBtn).not.toBeNull();
      click(showAllBtn);
      expect(harness.container.querySelectorAll('[data-testid="sidebar-tag-pill"]').length).toBe(10);
      click(
        [...harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="sidebar-tag-pill"]')].find(
          (button) => button.textContent?.includes("work/deep"),
        ),
      );
      expect(selectedTags).toEqual(["work/deep"]);
    } finally {
      await handle.unmount();
    }
  });

  it("renders workspace account menu actions and quick capture shortcuts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const handle = await renderWithApp(
      <SidebarWorkspaceMenu
        isPeek={false}
        onCloseDrawers={() => calls.push("close")}
        onOpenCommandPalette={() => calls.push("command")}
        onOpenNewDoc={(options) => calls.push(`new:${options?.kind ?? "default"}`)}
        onOpenSettingsModal={() => calls.push("settings")}
        onOpenWorkspaceSettings={() => calls.push("workspace-settings")}
        onSetSidebarCollapsed={(collapsed) => calls.push(`collapsed:${collapsed}`)}
        onSignOut={() => {
          calls.push("signout");
          return Promise.resolve();
        }}
        permissionLabels={{ read: "Read", append: "Append", write: "Write", admin: "Admin" }}
        whoami={{
          workspaceId: asWorkspaceId("ws_default"),
          principalKind: "user",
          tokenId: null,
          tokenName: "OWNER SESSION",
          userId: asUserId("usr_alice"),
          scope: {
            permission: "admin",
            spaceIds: "*",
            includeDescendants: true,
            denyHardDelete: false,
          },
          visibleSpaces: [],
          effectiveSummary: {
            permission: "admin",
            allowedSpaceIds: "*",
            includeDescendants: true,
            tagAllowlist: null,
            allowedEntityTypes: null,
            allowedTrustTiers: null,
            denyHardDelete: false,
          },
        }}
        workspaceInitial="A"
        workspaceName="Alice Workspace"
      />,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Alice Workspace");
      click(harness.container.querySelector("button[aria-label*='Workspace menu']"));
      expect(harness.document.body.textContent).not.toContain("Principal:");
      expect(harness.document.body.textContent).not.toContain("OWNER SESSION");
      expect(harness.document.body.textContent).toContain("Owner");
      const menuPopup = harness.document.body.querySelector<HTMLElement>('[data-slot="content"][role="menu"]');
      expect(menuPopup?.className).toContain("w-68");
      const menuItems = [...harness.document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(menuItems.some((item) => item.textContent?.includes("Toggle Light / Dark"))).toBe(false);
      expect(menuItems.some((item) => item.textContent?.includes("Brand Accent"))).toBe(false);
      expect(menuItems.some((item) => item.textContent?.includes("Customize sidebar"))).toBe(false);
      expect(menuItems.some((item) => item.textContent?.includes("Export Workspace ZIP"))).toBe(false);
      const prefs = menuItems.find((item) => item.textContent?.includes("Preferences"));
      expect(prefs?.textContent).toContain("⌘,");
      click(prefs);
      expect(calls).toContain("settings");
      click(harness.container.querySelector('[data-testid="sidebar-unified-create-btn"]'));
      expect(calls).toContain("new:default");
      click(
        [...harness.container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.includes("Search or run a command"),
        ),
      );
      expect(calls).toContain("command");
      click(harness.container.querySelector('button[aria-label="Collapse sidebar"]'));
      expect(calls).toContain("collapsed:true");
    } finally {
      await handle.unmount();
    }
  });

  it("renders nav links, permission labels and hidden nav overflow menu", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createSidebarRouter(
      <div>
        <SidebarNavLink
          active
          badge="2"
          badgeVariant="warning"
          icon={<span>i</span>}
          label="Daily"
          onNavigate={() => {}}
          shortcut="G D"
          to="/daily"
        />
        <SidebarNavLink active={false} badgeDot icon={<span>i</span>} label="Inbox" to="/inbox" />
        <PermissionProbe />
        <SidebarPrimaryNavSection
          badgeStyle="dot"
          badgedNavSet={new Set<PrimaryNavItemId>(["tasks", "inbox"])}
          hiddenNavSet={new Set<PrimaryNavItemId>(["projects"])}
          onCloseDrawers={() => {}}
          orderedNavIds={normalizePrimaryNavOrder(DEFAULT_USER_PREFERENCES.sidebar.primaryNavOrder)}
          pathname="/daily"
          unifiedInboxCount={0}
        />
      </div>,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const nav = harness.container.querySelector("nav");
      expect(nav?.textContent).toContain("Today");
      expect(nav?.textContent).toContain("Tasks");
      expect(nav?.textContent).not.toContain("Inbox");
      const shortcut = Array.from(harness.container.querySelectorAll<HTMLElement>("kbd")).find(
        (el) => el.textContent?.includes("G D"),
      );
      expect(shortcut?.className).not.toContain("absolute");
      expect(shortcut?.className).toContain("hidden");
      expect(shortcut?.className).toContain("lg:group-hover/nav:inline-flex");
      expect(harness.container.querySelector('[data-testid="permission-labels"]')?.textContent).toContain(
        "Read",
      );
      expect(harness.container.querySelector('[data-testid="sidebar-more-nav-trigger"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("renders pinned documents, space tree actions and publish/new-doc callbacks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const router = createSidebarRouter(
      <SidebarSpacesAndPinnedSection
        activeSpaceId={SPACE.id}
        onCloseDrawers={() => calls.push("close")}
        onOpenNewDoc={(options) => calls.push(`new:${options?.kind ?? "default"}`)}
        onOpenSpaceDialog={() => calls.push("space-dialog")}
        onPublishGarden={(space) => calls.push(`publish:${space.id}`)}
        onTogglePinned={() => calls.push("toggle-pinned")}
        onToggleSpaces={() => calls.push("toggle-spaces")}
        pathname={`/docs/${DOC.id}`}
        pinnedDocs={[DOC]}
        pinnedExpanded
        spaceDocCountMap={new Map([[SPACE.id, 3]])}
        spaces={[SPACE]}
        spacesExpanded
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.textContent).toContain("Pinned Document");
      expect(harness.container.textContent).toContain("Sidebar Space");
      click(harness.container.querySelector('button[aria-label="New Space"]'));
      expect(calls).toContain("space-dialog");
      click(harness.container.querySelector("button[aria-expanded]"));
      expect(calls).toContain("toggle-pinned");

      // Space nodes carry a stable hook for the right-click EntityContextMenu and reuse the exact
      // same entry list inside the hover `•••` menu (single source of truth).
      expect(harness.container.querySelector(`[data-space-id="${SPACE.id}"]`)).not.toBeNull();
      click(harness.container.querySelector(`[data-space-id="${SPACE.id}"] button[aria-label="Space actions"]`));
      const schemaItem = [...harness.document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.includes("Field schema"),
      );
      click(schemaItem);
      expect(calls).toContain("close");
      expect(useWorkspaceShellStore.getState().spaceSchemaDialog).toMatchObject({
        open: true,
        spaceId: SPACE.id,
      });
      useWorkspaceShellStore.getState().closeSpaceSchemaDialog();
    } finally {
      await handle.unmount();
    }
  });

  it("renders shared DropIndicator on SpaceTreeRow before/after drop targets with depth inset", async () => {
    const harness = installWebDomHarness({ locale: "en-US" });
    const treeItem = { space: SPACE, children: [] };
    const noop = () => {};
    const noopContext = () => ({
      space: SPACE,
      isReadOnly: false,
      onCreateDoc: noop,
      onEditSpace: noop,
      onOpenFieldSchema: noop,
      onPublishGarden: noop,
      onArchiveSpace: noop,
    });
    const renderPosition = async (position: "before" | "after", depth: number) => {
      const handle = await renderWithApp(
        <RouterProvider
          router={createSidebarRouter(
            <SpaceTreeChildren
              activeSpaceId={null}
              contextHandlers={noopContext}
              depth={depth}
              dragSpaceState={{ spaceId: asSpaceId("spc_other"), parentId: null }}
              dropTargetSpace={{ spaceId: SPACE.id, position }}
              expandedSpaceIds={new Set()}
              isReadOnly={false}
              items={[treeItem]}
              onCreateDoc={noop}
              onDragEnd={noop}
              onDragLeave={noop}
              onDragOverTarget={noop}
              onDragStart={noop}
              onDropSibling={noop}
              onSelectSpace={noop}
              onToggleExpand={noop}
              spaceDocCountMap={new Map()}
            />,
          )}
        />,
        { container: harness.container },
      );
      try {
        const indicatorEl = harness.container.querySelector<HTMLElement>('[data-slot="drop-indicator"]');
        expect(indicatorEl?.className).toContain("inkade-drop-indicator");
        expect(indicatorEl?.getAttribute("data-placement")).toBe(position);
        expect(indicatorEl?.style.left).toBe(`${depth * 14 + 8}px`);
        expect(indicatorEl?.style.right).toBe("8px");
      } finally {
        await handle.unmount();
      }
    };

    try {
      await renderPosition("before", 1);
      await renderPosition("after", 0);
    } finally {
      harness.cleanup();
    }
  });
});
