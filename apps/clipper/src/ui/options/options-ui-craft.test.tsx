import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type Space } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useForm } from "react-hook-form";
import { OptionsAiSection } from "./OptionsAiSection.tsx";
import { ConnectionChangeDialog } from "./ConnectionChangeDialog.tsx";
import type { ClipperConnectionConflict } from "../../core/connection-gate.ts";
import { OptionsConnectionSection } from "./OptionsConnectionSection.tsx";
import { OptionsSitesSection } from "./OptionsSitesSection.tsx";
import { INITIAL_CAPTURE_SETTINGS } from "./options-schemas.ts";
import type { AiFormValues } from "./useOptionsQueueAndAi.ts";
import type { ConnectionFormValues } from "./useOptionsController.ts";
import { SidePanelRelatedTab } from "../sidepanel/SidePanelRelatedTab.tsx";
import { ClipperShellHeader } from "../shared/ClipperShellHeader.tsx";
import { buildClipperAuthRepairDetail } from "../shared/clipper-auth-repair.ts";
import { SpaceSelectField } from "../shared/SpaceSelectField.tsx";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";

const DOM_GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "SVGElement",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "Event",
  "FocusEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "matchMedia",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let isoLayoutEffectPatched = false;

function parentDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : ".";
}

function patchBaseUiIsoLayoutEffect(): void {
  if (isoLayoutEffectPatched) return;
  isoLayoutEffectPatched = true;
  const dynamicIsoLayoutEffect = (effect: () => void, deps: unknown[]): void => {
    if (typeof document === "undefined") return;
    // eslint-disable-next-line react-hooks/rules-of-hooks, react-hooks/exhaustive-deps -- mirrors Base UI's runtime gate
    useLayoutEffect(effect, deps);
  };
  const isoPaths = new Set<string>();
  for (const fromSpec of ["@inkade/ui", "@ctrl-ui/react"]) {
    try {
      const entry = Bun.resolveSync(fromSpec, import.meta.dir);
      const baseUiEntry = Bun.resolveSync("@base-ui/react", parentDir(entry));
      isoPaths.add(Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", parentDir(baseUiEntry)));
    } catch {
      // ignore unavailable peer path
    }
  }
  for (const isoPath of isoPaths) {
    void mock.module(isoPath, () => ({ useIsoLayoutEffect: dynamicIsoLayoutEffect }));
  }
}

interface DomEnv {
  readonly container: HTMLElement;
  cleanup(): void;
}

function installDomEnv(): DomEnv {
  patchBaseUiIsoLayoutEffect();
  const previous = new Map<string, PropertyDescriptor | undefined>(
    DOM_GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;

  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    SVGElement: win.SVGElement,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.MouseEvent,
    Event: win.Event,
    FocusEvent: win.FocusEvent,
    MutationObserver: win.MutationObserver,
    ResizeObserver: NoopResizeObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    matchMedia,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  return {
    container: win.document.getElementById("root") as HTMLElement,
    cleanup: () => {
      for (const key of DOM_GLOBAL_KEYS) {
        const descriptor = previous.get(key);
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      dom.window.close();
    },
  };
}

let env: DomEnv | null = null;
let root: Root | null = null;

beforeEach(() => {
  initInkadeI18n("en-US");
  patchBaseUiIsoLayoutEffect();
  env = installDomEnv();
  root = createRoot(env.container);
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  env?.cleanup();
  env = null;
});

function render(node: React.ReactElement): HTMLElement {
  act(() => {
    root?.render(node);
  });
  return env!.container;
}

function compactCircularEndAddon(button: Element | null): void {
  expect(button).not.toBeNull();
  const className = button?.className ?? "";
  expect(className).toContain("rounded-full");
  expect(className).toContain("size-5");
  expect(className).toContain("p-0");
}

function OptionsAiHarness(): React.ReactElement {
  const form = useForm<AiFormValues>({
    defaultValues: {
      aiEnabled: true,
      aiKind: "openai-compatible",
      aiBaseUrl: "https://api.example.com/v1",
      aiModel: "gpt-test",
      aiApiKey: "secret",
    },
  });
  return (
    <OptionsAiSection
      form={form}
      onProviderChange={() => undefined}
      onSubmit={() => undefined}
      onTestAi={() => undefined}
      testingAi={false}
    />
  );
}

function OptionsConnectionHarness(): React.ReactElement {
  const form = useForm<ConnectionFormValues>({
    defaultValues: { serverUrl: "http://127.0.0.1:3456", webAppUrl: "", token: "tok_test" },
  });
  return (
    <OptionsConnectionSection
      connInfo={null}
      form={form}
      onProbeLocalServer={() => undefined}
      onSubmit={() => undefined}
      onTestConnection={() => undefined}
      probing={false}
      testing={false}
    />
  );
}

describe("Clipper input endAddon and horizontal overflow craft", () => {
  test("uses compact circular endAddon buttons for AI key, connection token, and related search", () => {
    const aiContainer = render(<OptionsAiHarness />);
    compactCircularEndAddon(aiContainer.querySelector('button[aria-label="Show or hide secret"]'));

    const connectionContainer = render(<OptionsConnectionHarness />);
    compactCircularEndAddon(
      connectionContainer.querySelector('button[aria-label="Show or hide secret"]'),
    );

    useSidePanelStore.setState({
      relatedQuery: "alpha",
      relatedQueryEdited: true,
      relatedScope: "title",
      relatedHits: [],
      relatedLoading: false,
      relatedError: "",
    });
    const relatedContainer = render(
      <SidePanelRelatedTab
        isConfigured
        onAppendDaily={() => undefined}
        onCiteInAde={() => undefined}
        onOpenDoc={() => undefined}
        onSearchSubmit={() => undefined}
      />,
    );
    compactCircularEndAddon(relatedContainer.querySelector('button[aria-label="Clear search"]'));
    compactCircularEndAddon(relatedContainer.querySelector('button[aria-label="Recall"]'));
  });

  test("C-P1-03: SidePanelRelatedTab truncates unbroken long titles without overflowing the row", () => {
    const longTitle =
      "UnbrokenSuperLongURLTitleCheck_https://example.com/extremely/long/unbroken/path/segment/without/spaces/that/should/truncate_1234567890";
    useSidePanelStore.setState({
      relatedQuery: "needle",
      relatedQueryEdited: true,
      relatedScope: "title",
      relatedHits: [
        {
          documentId: asDocumentId("doc_long_title_1"),
          title: longTitle,
          snippet: "matching snippet",
          matchSource: "keyword",
        },
      ],
      relatedLoading: false,
      relatedError: "",
    });
    const relatedContainer = render(
      <SidePanelRelatedTab
        isConfigured
        onAppendDaily={() => undefined}
        onCiteInAde={() => undefined}
        onOpenDoc={() => undefined}
        onSearchSubmit={() => undefined}
      />,
    );
    const titleButton = relatedContainer.querySelector<HTMLButtonElement>(`button[title="${longTitle}"]`);
    expect(titleButton).not.toBeNull();
    expect(titleButton?.parentElement?.className ?? "").toContain("min-w-0");
    expect(titleButton?.className ?? "").toContain("max-w-full");
    expect(titleButton?.className ?? "").toContain("overflow-hidden");
    const innerSpan = titleButton?.querySelector("span");
    expect(innerSpan).not.toBeNull();
    expect(innerSpan?.className ?? "").toContain("min-w-0");
    expect(innerSpan?.className ?? "").toContain("truncate");
  });

  test("C-P1-18 & C-P1-01: ClipperShellHeader avoids icon-only square badge trigger and surfaces auth repair CTA", async () => {
    let pairCalls = 0;
    const repair = buildClipperAuthRepairDetail({
      error: "Authentication or token is invalid. Please reconfigure.",
      settings: { serverUrl: "http://127.0.0.1:3456", webAppUrl: "" },
    });
    expect(repair.authExpired).toBe(true);
    const container = render(
      <ClipperShellHeader
        connectionBadge={{ connected: false, connecting: false }}
        connectionDetail={{
          error: "Authentication or token is invalid. Please reconfigure.",
          authExpired: repair.authExpired,
          onOneClickPair: () => {
            pairCalls += 1;
          },
          onOpenOptions: () => undefined,
          onRetryConnect: () => undefined,
        }}
        flushingOffline={false}
        isConfigured
        offlineCount={0}
        onFlushOffline={() => undefined}
      />,
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="clipper-connection-status-trigger"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute("data-icon-only")).not.toBe("true");
    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });
    const popover = env!.container.ownerDocument.querySelector(
      '[data-testid="clipper-connection-status-popover"]',
    );
    expect(popover).not.toBeNull();
    expect(popover?.textContent ?? "").toContain("Sign-in or Token Expired");
    const pairBtn = Array.from(popover?.querySelectorAll("button") ?? []).find((btn) =>
      (btn.textContent ?? "").includes("One-Click Pair"),
    );
    expect(pairBtn).not.toBeUndefined();
    act(() => {
      pairBtn?.click();
    });
    expect(pairCalls).toBe(1);
    act(() => {
      root?.unmount();
    });
    root = null;
  });

  test("OptionsSitesSection category strip fades only while it overflows and stays short of the right edge", () => {
    const container = render(
      <OptionsSitesSection
        capture={INITIAL_CAPTURE_SETTINGS}
        onUpdatePatch={() => undefined}
      />,
    );
    const scroller = container.querySelector<HTMLElement>('[data-testid="sites-category-scroll"]');
    expect(scroller).not.toBeNull();
    expect(scroller?.className).toContain("inkade-scroll-fade-x");
    expect(scroller?.getAttribute("data-scroll-fade-x")).toBeNull();

    Object.defineProperty(scroller!, "scrollWidth", { configurable: true, get: () => 640 });
    Object.defineProperty(scroller!, "clientWidth", { configurable: true, get: () => 360 });
    Object.defineProperty(scroller!, "scrollLeft", { configurable: true, writable: true, value: 0 });
    act(() => {
      scroller!.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(scroller?.getAttribute("data-scroll-fade-x")).toBe("right");

    scroller!.scrollLeft = 280;
    act(() => {
      scroller!.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(scroller?.getAttribute("data-scroll-fade-x")).toBeNull();

    Object.defineProperty(scroller!, "scrollWidth", { configurable: true, get: () => 360 });
    scroller!.scrollLeft = 0;
    act(() => {
      scroller!.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(scroller?.getAttribute("data-scroll-fade-x")).toBeNull();
  });

  test("F-P3-18: ConnectionChangeDialog stacks footer rows cleanly at sm+ breakpoints", () => {
    const conflict: ClipperConnectionConflict = {
      oldScopeKey: "scope_old",
      nextScopeKey: "scope_new",
      counts: {
        pending: 1,
        retryWait: 0,
        deadLetter: 0,
        evicted: 0,
        drafts: 1,
        tagCache: 0,
        total: 2,
      },
      identity: {
        oldVerified: true,
        newVerified: true,
        oldSource: "live",
        newSource: "live",
        samePrincipal: false,
        sameWorkspace: true,
        newHasWritePermission: true,
        migrationAllowed: false,
        migrationBlockedReason: "principal-mismatch",
      },
      actions: ["archive", "export", "discard", "cancel"],
    };
    render(
      <ConnectionChangeDialog
        backupExported={false}
        busy={null}
        conflict={conflict}
        onCancel={() => undefined}
        onDecide={() => undefined}
        open
      />,
    );
    const dialog = env!.container.ownerDocument.querySelector('[data-testid="connection-change-dialog"]');
    expect(dialog).not.toBeNull();
    const footer = dialog?.querySelector('[data-slot="footer"]');
    expect(footer).not.toBeNull();
    const classes = footer?.className ?? "";
    expect(classes).toContain("flex-col");
    expect(classes).toContain("sm:flex-col");
    expect(classes).toContain("sm:items-stretch");
    expect(classes).toContain("sm:justify-start");
    expect(classes).not.toContain("sm:flex-row");
    expect(classes).not.toContain("sm:justify-end");
    // Unmount while rAF globals are still active so Base UI's focus cleanup never leaks past afterEach.
    act(() => {
      root?.unmount();
    });
    root = null;
  });

  test("SpaceSelectField renders hierarchical indentation and auto search above threshold", async () => {
    const workspaceId = asWorkspaceId("ws_default");
    const makeSpace = (id: string, name: string, parentId: string | null, sortOrder: number): Space => ({
      id: asSpaceId(id),
      workspaceId,
      parentId: parentId ? asSpaceId(parentId) : null,
      slug: id,
      name,
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
      sortOrder,
      archivedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const spaces: Space[] = [
      makeSpace("spc_research", "Research", null, 1),
      makeSpace("spc_ai", "AI", "spc_research", 1),
      makeSpace("spc_inbox", "Inbox", null, 2),
      makeSpace("spc_work", "Work", null, 3),
      makeSpace("spc_life", "Life", null, 4),
      makeSpace("spc_archive", "Archive", null, 5),
    ];
    const changes: string[] = [];
    const container = render(
      <SpaceSelectField
        id="sp-space-test"
        label="Space"
        onChange={(next) => changes.push(next)}
        spaces={spaces}
        value={asSpaceId("spc_ai")}
      />,
    );
    const trigger = container.querySelector<HTMLButtonElement>("#sp-space-test");
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute("aria-label")).toBeNull();
    expect(trigger?.textContent).toContain("AI");
    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });
    const childOption = env!.container.ownerDocument.querySelector<HTMLElement>(
      '[data-picker-option="spc_ai"]',
    );
    expect(childOption).not.toBeNull();
    expect(childOption?.textContent).toContain("AI");
    expect(childOption?.querySelector("span[style]")?.getAttribute("style") ?? "").toContain(
      "12px",
    );
    expect(
      env!.container.ownerDocument.querySelector<HTMLInputElement>(
        'input[placeholder="Filter…"]',
      ),
    ).not.toBeNull();
    expect(
      env!.container.ownerDocument.querySelector('[role="listbox"]')?.getAttribute("aria-label"),
    ).toBe("Space");
    act(() => {
      root?.unmount();
    });
    root = null;
  });
});
