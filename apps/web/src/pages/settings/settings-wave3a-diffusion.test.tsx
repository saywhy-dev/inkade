import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asSpaceId,
  asWorkflowStateId,
  asWorkspaceId,
  type WorkspaceTagEntry,
} from "@inkade/core";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { SpaceEntitySchemaDialog } from "../../features/spaces/SpaceEntitySchemaDialog.tsx";
import { SETTINGS_SECTION_REGISTRY } from "./registry.ts";
import { SettingsLayout } from "./SettingsLayout.tsx";
import { SettingsMobileHeader } from "./SettingsMobileHeader.tsx";
import { TagsTemplatesSettings } from "./TagsTemplatesSettings.tsx";
import { WorkflowStatesPanel } from "./WorkflowStatesPanel.tsx";

function wrapInMemoryRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings/general"] }),
  });
  return <RouterProvider router={router} />;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function typeInto(dom: WebDomHarness, input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}

function installSettingsHarness(): WebDomHarness {
  const dom = installWebDomHarness({ locale: "en-US" });
  dom.window.scrollTo = () => {};
  Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
  return dom;
}

describe("Wave 3A settings diffusion: endAddon circles, close hit target, narrow headers", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("uses compact circular addon clear buttons and enlarges the modal close hit target", async () => {
    harness = installSettingsHarness();
    const dom = harness;
    rendered = await renderWithApp(
      wrapInMemoryRouter(
        <SettingsLayout activeSection="general" mode="modal" onClose={() => undefined} onSelectSection={() => undefined} track="personal">
          <div>Body</div>
        </SettingsLayout>,
      ),
      { container: dom.container },
    );

    const railInput = dom.container.querySelector<HTMLInputElement>(
      'aside input[aria-label="Filter settings…"]',
    );
    expect(railInput).not.toBeNull();
    typeInto(dom, railInput!, "appearance");

    const clearButton = await waitForCondition(
      () => dom.container.querySelector<HTMLButtonElement>('aside button[aria-label="Clear filter"]'),
      { label: "settings clear addon appears" },
    );
    expect(clearButton.className).toContain("rounded-full");
    expect(clearButton.className).toContain("size-5");

    const desktopClose = dom.container.querySelector<HTMLButtonElement>(
      '[data-slot="settings-content-pane"] button[aria-label="Close settings"]',
    );
    expect(desktopClose).not.toBeNull();
    expect(desktopClose?.getAttribute("data-inkade-size")).toBe("icon-sm");
    expect(desktopClose?.getAttribute("data-touch-expand")).toBe("true");
    await rendered.unmount();
    rendered = null;

    const fetchImpl = (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const tag: WorkspaceTagEntry = {
        workspaceId: asWorkspaceId("ws_default"),
        tagKey: "design",
        displayName: "Design",
        color: "emerald",
        icon: null,
        description: "",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        count: 2,
      };
      if (url.endsWith("/api/v1/tags")) return Promise.resolve(jsonResponse({ tags: [tag] }));
      if (url.includes("/api/v1/templates")) return Promise.resolve(jsonResponse({ templates: [] }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    };
    const client = createTestInkadeClient(fetchImpl);
    const tagContainer = dom.document.createElement("div");
    dom.document.body.appendChild(tagContainer);
    rendered = await renderWithApp(wrapInMemoryRouter(<TagsTemplatesSettings />), {
      container: tagContainer,
      client,
    });

    const tagInput = await waitForCondition(
      () => tagContainer.querySelector<HTMLInputElement>('input[aria-label="Filter tags…"]'),
      { label: "tags filter input rendered" },
    );
    typeInto(dom, tagInput, "design");
    const tagClear = await waitForCondition(
      () => tagContainer.querySelector<HTMLButtonElement>('button[aria-label="Clear filter"]'),
      { label: "tags clear addon appears" },
    );
    expect(tagClear.className).toContain("rounded-full");
    expect(tagClear.className).toContain("size-5");
  });

  it("keeps mobile settings tabs untruncated and only fades the nav while it overflows right", async () => {
    harness = installSettingsHarness();
    const dom = harness;
    const personalSections = SETTINGS_SECTION_REGISTRY.filter((entry) => entry.track === "personal");
    const modalContainer = dom.document.createElement("div");
    dom.document.body.appendChild(modalContainer);
    rendered = await renderWithApp(
      <SettingsMobileHeader
        activeSection="account"
        filterQuery=""
        filteredSections={personalSections}
        isModal
        onClose={() => undefined}
        onFilterChange={() => undefined}
        onOpenFullPage={() => undefined}
        onSelectSection={() => undefined}
      />,
      { container: modalContainer },
    );
    const compactNav = modalContainer.querySelector('nav[aria-label="Settings navigation"]');
    expect(compactNav).not.toBeNull();
    expect(compactNav?.className).not.toContain("mask-image");
    const compactTabs = Array.from(compactNav!.querySelectorAll<HTMLButtonElement>("button"));
    expect(compactTabs.map((button) => button.textContent?.trim())).toEqual([
      "General",
      "Appearance",
      "Behavior",
      "Account",
    ]);
    for (const button of compactTabs) {
      expect(button.className).toContain("min-w-0");
      expect(button.className).toContain("flex-1");
      expect(button.querySelector("svg")?.getAttribute("class")).toContain("min-[360px]:block");
    }
    await rendered.unmount();
    rendered = null;

    const scrollContainer = dom.document.createElement("div");
    dom.document.body.appendChild(scrollContainer);
    rendered = await renderWithApp(
      <SettingsMobileHeader
        activeSection="workspace"
        filterQuery="active"
        filteredSections={SETTINGS_SECTION_REGISTRY}
        isModal
        onClose={() => undefined}
        onFilterChange={() => undefined}
        onOpenFullPage={() => undefined}
        onSelectSection={() => undefined}
      />,
      { container: scrollContainer },
    );
    const nav = await waitForCondition(
      () => scrollContainer.querySelector<HTMLElement>('nav[aria-label="Settings navigation"]'),
      { label: "mobile settings nav rendered" },
    );
    expect(nav.className).toContain("inkade-scroll-fade-x");
    expect(nav.getAttribute("data-scroll-fade-x")).toBeNull();

    Object.defineProperty(nav, "scrollWidth", { configurable: true, get: () => 520 });
    Object.defineProperty(nav, "clientWidth", { configurable: true, get: () => 320 });
    Object.defineProperty(nav, "scrollLeft", { configurable: true, writable: true, value: 0 });
    act(() => {
      nav.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    expect(nav.getAttribute("data-scroll-fade-x")).toBe("right");

    nav.scrollLeft = 200;
    act(() => {
      nav.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    expect(nav.getAttribute("data-scroll-fade-x")).toBeNull();
  });

  it("stacks narrow schema entity tabs into a full-width 3-column grid", async () => {
    harness = installSettingsHarness();
    const dom = harness;
    const client = createTestInkadeClient();
    client.propertySchemas.list = () => Promise.resolve([]);
    rendered = await renderWithApp(
      <SpaceEntitySchemaDialog
        onOpenChange={() => undefined}
        open
        spaceId={asSpaceId("spc_schema_wave3")}
        spaceName="Research"
      />,
      { container: dom.container, client },
    );
    const segmented = await waitForCondition(
      () => dom.document.body.querySelector<HTMLElement>('[data-testid="schema-entity-type-document"]')?.closest('[data-slot="segmented-control"]'),
      { label: "schema entity segmented control rendered" },
    );
    expect(segmented.className).toContain("grid");
    expect(segmented.className).toContain("w-full");
    expect(segmented.className).toContain("grid-cols-3");
    const row = segmented.parentElement;
    expect(row?.className).toContain("flex-col");
    expect(row?.className).toContain("min-w-0");
  });

  it("wraps workflow state badges instead of squeezing the name/action on narrow rows", async () => {
    harness = installSettingsHarness();
    const dom = harness;
    const state = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_narrow"),
      name: "Waiting for external review",
      isDefault: true,
    });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/workflow-states")) return Promise.resolve(jsonResponse({ states: [state] }));
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    rendered = await renderWithApp(<WorkflowStatesPanel />, { container: dom.container, client });
    const row = await waitForCondition(
      () => dom.container.querySelector<HTMLElement>(`[data-workflow-state-id="${state.id}"]`),
      { label: "workflow state row rendered" },
    );
    expect(row.className).toContain("min-w-0");
    const content = row.firstElementChild;
    expect(content?.className).toContain("flex-wrap");
    const trigger = row.querySelector<HTMLButtonElement>(`[data-testid="workflow-state-menu-${state.id}"]`);
    expect(trigger?.className).toContain("shrink-0");
  });
});
