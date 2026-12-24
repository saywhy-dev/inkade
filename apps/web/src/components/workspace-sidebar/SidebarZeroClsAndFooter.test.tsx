import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSavedViewId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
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
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { WorkspaceSidebar } from "../WorkspaceSidebar.tsx";
import {
  readLastPinnedCount,
  SidebarSpacesAndPinnedSection,
  writeLastPinnedCount,
} from "./SidebarSpacesAndPinnedSection.tsx";
import { SidebarViewsAndTagsSection } from "./SidebarTagTree.tsx";

const SPACE = makeTestSpace({ id: asSpaceId("spc_cls"), name: "CLS Space", color: "indigo", icon: "book" });
const VIEW: SavedView = {
  id: asSavedViewId("sv_cls"),
  workspaceId: asWorkspaceId("ws_default"),
  targetEntityType: "document",
  name: "Saved CLS View",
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

function createTestRouter(ui: ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui, notFoundComponent: () => null });
  const paths = ["/daily", "/inbox", "/tasks", "/library", "/graph", "/search", "/trash", "/settings"];
  const children = paths.map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }));
  const docRoute = createRoute({ getParentRoute: () => rootRoute, path: "/docs/$docId", component: () => null });
  const spaceRoute = createRoute({ getParentRoute: () => rootRoute, path: "/spaces/$spaceId", component: () => null });
  const settingsSectionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings/$section", component: () => null });
  return createRouter({
    routeTree: rootRoute.addChildren([...children, docRoute, spaceRoute, settingsSectionRoute]),
    history: createMemoryHistory({ initialEntries: ["/daily"] }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("sidebar zero-CLS skeleton, kind icons, footer gear & deduplicated menu", () => {
  let harness: WebDomHarness | null = null;
  let origScrollTo: PropertyDescriptor | undefined;

  function installDomWithScrollStub(): WebDomHarness {
    const next = installWebDomHarness({ locale: "en-US" });
    origScrollTo = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    next.window.scrollTo = () => {};
    return next;
  }

  afterEach(() => {
    if (origScrollTo) Object.defineProperty(globalThis, "scrollTo", origScrollTo);
    else delete (globalThis as Record<string, unknown>).scrollTo;
    origScrollTo = undefined;
    harness?.cleanup();
    harness = null;
  });

  it("renders DocumentKindIcon per pinned document kind and disables GridDisclosure transition until manual toggle", async () => {
    harness = installDomWithScrollStub();
    const docs = [
      makeTestDoc({ id: asDocumentId("doc_outline"), kind: "outline", title: "Daily Outline", pinned: true }),
      makeTestDoc({ id: asDocumentId("doc_article"), kind: "article", title: "Long Article", pinned: true }),
      makeTestDoc({ id: asDocumentId("doc_clip"), kind: "clip", title: "Web Clip", pinned: true }),
    ];

    let pinnedExpanded = true;
    let spacesExpanded = true;
    let viewsExpanded = true;
    let tagsExpanded = true;

    const router = createTestRouter(
      <div>
        <SidebarSpacesAndPinnedSection
          activeSpaceId={SPACE.id}
          docsLoading={false}
          onCloseDrawers={() => {}}
          onOpenNewDoc={() => {}}
          onOpenSpaceDialog={() => {}}
          onPublishGarden={() => {}}
          onTogglePinned={() => {
            pinnedExpanded = !pinnedExpanded;
          }}
          onToggleSpaces={() => {
            spacesExpanded = !spacesExpanded;
          }}
          pathname="/daily"
          pinnedDocs={docs}
          pinnedExpanded={pinnedExpanded}
          spaceDocCountMap={new Map([[SPACE.id, 3]])}
          spaces={[SPACE]}
          spacesExpanded={spacesExpanded}
          workspaceId="ws_cls_test"
        />
        <SidebarViewsAndTagsSection
          activeLibraryTag={null}
          activeSavedViewId={null}
          onDeleteSavedView={() => {}}
          onOpenSavedView={() => {}}
          onOpenSavedViewDialog={() => {}}
          onSelectTag={() => {}}
          onToggleTagsExpanded={() => {
            tagsExpanded = !tagsExpanded;
          }}
          onToggleViewsExpanded={() => {
            viewsExpanded = !viewsExpanded;
          }}
          savedViews={[VIEW]}
          tags={[{ tag: "eng", count: 2 }]}
          tagsExpanded={tagsExpanded}
          viewsExpanded={viewsExpanded}
        />
      </div>,
    );

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const kindIcons = Array.from(
        harness.container.querySelectorAll<HTMLElement>(
          '[data-testid="sidebar-pinned-section"] [data-slot="document-kind-icon"]',
        ),
      );
      expect(kindIcons.map((el) => el.getAttribute("data-kind"))).toEqual(["outline", "article", "clip"]);

      const disclosures = Array.from(
        harness.container.querySelectorAll<HTMLElement>('[data-slot="grid-disclosure"]'),
      );
      expect(disclosures.length).toBe(4);
      for (const el of disclosures) {
        expect(el.className.split(/\s+/)).toContain("transition-none");
      }

      const pinnedToggle = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="sidebar-pinned-section"] > button[aria-expanded]',
      );
      const tagsToggle = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="sidebar-tags-section"] > button[aria-expanded]',
      );
      click(pinnedToggle);
      click(tagsToggle);

      const pinnedDisclosure = harness.container.querySelector<HTMLElement>(
        '[data-testid="sidebar-pinned-section"] [data-slot="grid-disclosure"]',
      );
      const tagsDisclosure = harness.container.querySelector<HTMLElement>(
        '[data-testid="sidebar-tags-section"] [data-slot="grid-disclosure"]',
      );
      expect(pinnedDisclosure?.className.split(/\s+/) ?? []).not.toContain("transition-none");
      expect(tagsDisclosure?.className.split(/\s+/) ?? []).not.toContain("transition-none");
    } finally {
      await handle.unmount();
    }
  });

  it("reserves exact-height Skeleton rows from cached pinned count while docsLoading and persists updated count", async () => {
    harness = installDomWithScrollStub();
    writeLastPinnedCount("ws_cache", 4);
    expect(readLastPinnedCount("ws_cache")).toBe(4);

    const loadingRouter = createTestRouter(
      <SidebarSpacesAndPinnedSection
        activeSpaceId={null}
        docsLoading
        onCloseDrawers={() => {}}
        onOpenNewDoc={() => {}}
        onOpenSpaceDialog={() => {}}
        onPublishGarden={() => {}}
        onTogglePinned={() => {}}
        onToggleSpaces={() => {}}
        pathname="/daily"
        pinnedDocs={[]}
        pinnedExpanded
        spaceDocCountMap={new Map()}
        spaces={[SPACE]}
        spacesExpanded
        workspaceId="ws_cache"
      />,
    );

    const loadingHandle = await renderWithApp(<RouterProvider router={loadingRouter} />, {
      container: harness.container,
    });
    try {
      const skeletonSection = harness.container.querySelector('[data-testid="sidebar-pinned-skeleton"]');
      expect(skeletonSection).not.toBeNull();
      const skeletonRows = skeletonSection?.querySelectorAll(".h-7") ?? [];
      expect(skeletonRows.length).toBe(4);
    } finally {
      await loadingHandle.unmount();
    }

    writeLastPinnedCount("ws_zero", 0);
    const zeroRouter = createTestRouter(
      <SidebarSpacesAndPinnedSection
        activeSpaceId={null}
        docsLoading
        onCloseDrawers={() => {}}
        onOpenNewDoc={() => {}}
        onOpenSpaceDialog={() => {}}
        onPublishGarden={() => {}}
        onTogglePinned={() => {}}
        onToggleSpaces={() => {}}
        pathname="/daily"
        pinnedDocs={[]}
        pinnedExpanded
        spaceDocCountMap={new Map()}
        spaces={[SPACE]}
        spacesExpanded
        workspaceId="ws_zero"
      />,
    );
    const zeroHandle = await renderWithApp(<RouterProvider router={zeroRouter} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="sidebar-pinned-skeleton"]')).toBeNull();
    } finally {
      await zeroHandle.unmount();
    }

    const loadedRouter = createTestRouter(
      <SidebarSpacesAndPinnedSection
        activeSpaceId={null}
        docsLoading={false}
        onCloseDrawers={() => {}}
        onOpenNewDoc={() => {}}
        onOpenSpaceDialog={() => {}}
        onPublishGarden={() => {}}
        onTogglePinned={() => {}}
        onToggleSpaces={() => {}}
        pathname="/daily"
        pinnedDocs={[
          makeTestDoc({ id: asDocumentId("doc_1"), pinned: true }),
          makeTestDoc({ id: asDocumentId("doc_2"), pinned: true }),
        ]}
        pinnedExpanded
        spaceDocCountMap={new Map()}
        spaces={[SPACE]}
        spacesExpanded
        workspaceId="ws_cache"
      />,
    );
    const loadedHandle = await renderWithApp(<RouterProvider router={loadedRouter} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="sidebar-pinned-skeleton"]')).toBeNull();
      expect(readLastPinnedCount("ws_cache")).toBe(2);
    } finally {
      await loadedHandle.unmount();
    }
  });

  it("mounts WorkspaceSidebar with footer settings trigger, zero nativeButton warning, and no duplicate workspace settings", async () => {
    harness = installDomWithScrollStub();
    const warnings: string[] = [];
    const origError = console.error;
    const origWarn = console.warn;
    console.error = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: asWorkspaceId("ws_primary"),
              principalKind: "user",
              tokenId: null,
              tokenName: "Owner",
              userId: asUserId("usr_1"),
              scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
              visibleSpaces: [],
              effectiveSummary: {
                permission: "admin",
                allowedSpaceIds: "*",
                includeDescendants: true,
                tagAllowlist: null,
                allowedEntityTypes: null,
                denyHardDelete: false,
              },
              workspaces: [
                {
                  workspaceId: asWorkspaceId("ws_primary"),
                  name: "Primary Studio",
                  slug: "primary",
                  role: "owner",
                  memberCount: 2,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/workspaces")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaces: [
                {
                  workspaceId: asWorkspaceId("ws_primary"),
                  name: "Primary Studio",
                  slug: "primary",
                  role: "owner",
                  memberCount: 2,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      const customView: SavedView = {
        id: asSavedViewId("view_exp_board"),
        workspaceId: asWorkspaceId("ws_primary"),
        targetEntityType: "custom:experiment",
        name: "Experiment Board",
        filter: { propertyFilter: { status: "running" } },
        displayMode: "board",
        groupByField: "status",
        visibleColumns: null,
        columnWidths: null,
        sortRules: null,
        sortOrder: 0,
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      };
      return Promise.resolve(
        new Response(JSON.stringify({ spaces: [], documents: [], savedViews: [customView] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    let settingsOpened = 0;
    const router = createTestRouter(
      <WorkspaceSidebar
        effectiveTheme="light"
        isSettingsRoute={false}
        onCloseDrawers={() => {}}
        onOpenCommandPalette={() => {}}
        onOpenNewDoc={() => {}}
        onOpenSavedViewDialog={() => {}}
        onOpenSettingsModal={() => {
          settingsOpened += 1;
        }}
        onOpenShortcuts={() => {}}
        onOpenSpaceDialog={() => {}}
        onSetSidebarCollapsed={() => {}}
        onToggleTheme={() => {}}
        pathname="/daily"
        realtimeState="connected"
        reconnectAttempt={0}
        searchStr=""
      />,
    );

    try {
      const handle = await renderWithApp(<RouterProvider router={router} />, {
        container: harness.container,
        client,
      });
      try {
        const settingsBtn = await waitForCondition(
          () => harness?.container.querySelector<HTMLButtonElement>('[data-testid="sidebar-settings-trigger"]') ?? null,
          { label: "sidebar settings trigger" },
        );
        await waitForCondition(
          () => harness?.container.textContent?.includes("Experiment Board") === true,
          { label: "custom:* saved view remains visible in WorkspaceSidebar" },
        );
        const footer = harness.container.querySelector<HTMLElement>('[data-testid="sidebar-footer-bar"]');
        const footerActions = harness.container.querySelector<HTMLElement>('[data-testid="sidebar-footer-actions"]');
        expect(footer?.firstElementChild).toBe(footerActions);
        expect(footer?.children.length).toBe(1);
        expect(settingsBtn.getAttribute("data-inkade-size")).toBe("icon-sm");
        expect(settingsBtn.getAttribute("data-icon-only")).toBe("true");
        const helpBtn = harness.container.querySelector<HTMLElement>('[data-testid="sidebar-help-menu-trigger"]');
        expect(helpBtn?.getAttribute("data-inkade-size")).toBe("icon-sm");
        expect(helpBtn?.getAttribute("data-icon-only")).toBe("true");
        const trashLink = footerActions?.querySelector<HTMLElement>('a[aria-label="Trash"]');
        expect(trashLink?.getAttribute("data-inkade-size")).toBe("icon-sm");
        expect(trashLink?.getAttribute("data-icon-only")).toBe("true");

        click(settingsBtn);
        expect(settingsOpened).toBe(1);

        const wsMenuBtn = await waitForCondition(
          () => harness?.container.querySelector<HTMLButtonElement>("button[aria-label*='Primary Studio']") ?? null,
          { label: "workspace menu trigger" },
        );
        click(wsMenuBtn);

        await waitForCondition(
          () => harness?.document.body.querySelector('[data-testid="workspace-menu-preferences"]') ?? null,
          { label: "workspace menu popup" },
        );

        expect(harness.document.body.querySelector('[data-testid="workspace-switcher-manage"]')).toBeNull();
        expect(harness.document.body.querySelector('[data-testid="workspace-menu-workspace-settings"]')).not.toBeNull();
        expect(warnings.some((msg) => msg.includes("nativeButton"))).toBe(false);
      } finally {
        await handle.unmount();
      }
    } finally {
      console.error = origError;
      console.warn = origWarn;
    }
  });
});
