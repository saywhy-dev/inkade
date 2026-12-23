import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, type Space } from "@inkade/core";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { InboxView } from "../inbox/InboxView.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  UnifiedFilterTrigger,
} from "./UnifiedFilterBuilder.tsx";

const MASTER_DETAIL_DIMENSIONS: readonly FilterDimensionDefinition[] = [
  {
    id: "priority",
    label: "Priority",
    multiple: true,
    allowExclude: true,
    options: [
      { value: "high", label: "High" },
      { value: "medium", label: "Medium" },
      { value: "low", label: "Low" },
    ],
  },
  {
    id: "kind",
    label: "Type",
    multiple: true,
    allowExclude: true,
    options: [
      { value: "article", label: "Article" },
      { value: "clip", label: "Clip" },
      { value: "high_note", label: "High Note" },
    ],
  },
  {
    id: "unread",
    label: "Unread",
    multiple: false,
    allowExclude: true,
    options: [{ value: "unread", label: "Unread only" }],
  },
  {
    id: "pinned_only",
    label: "Pinned",
    multiple: false,
    allowExclude: false,
    options: [{ value: "pinned", label: "Pinned" }],
  },
];

function setInputValue(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function dispatchKey(target: Element, key: string): KeyboardEvent {
  let event!: KeyboardEvent;
  act(() => {
    event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key });
    target.dispatchEvent(event);
  });
  return event;
}

function installMatchMediaStub(win: WebDomHarness["window"], isMobile: boolean): void {
  const stub = (query: string) => ({
    matches: query.includes("max-width: 639px") ? isMobile : !isMobile,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  });
  Object.defineProperty(win, "matchMedia", { configurable: true, writable: true, value: stub });
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, writable: true, value: stub });
}

function createEmptyInboxClient(space: Space) {
  return createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/whoami")) {
      return Promise.resolve(
        new Response(JSON.stringify({ principalId: "usr_1", scope: { permission: "admin", spaceIds: "*" } }), {
          status: 200,
        }),
      );
    }
    if (url.includes("/api/v1/spaces")) {
      return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200 }));
    }
    if (url.includes("/api/v1/inbox/feed")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                kind: "triage",
                id: "triage:doc_1",
                documentId: "doc_1",
                spaceId: space.id,
                documentKind: "clip",
                title: "Clip One",
                updatedAt: "2026-12-20T00:00:00.000Z",
                isRead: false,
                document: {
                  id: "doc_1",
                  workspaceId: space.workspaceId,
                  spaceId: space.id,
                  kind: "clip",
                  title: "Clip One",
                  bodyExcerpt: "excerpt",
                  tags: [],
                  status: "active",
                  pinned: false,
                  version: 1,
                  createdAt: "2026-12-20T00:00:00.000Z",
                  updatedAt: "2026-12-20T00:00:00.000Z",
                  archivedAt: null,
                  trashedAt: null,
                  triage: { markedUnread: true },
                },
              },
            ],
            nextCursor: null,
            counts: { total: 1, unread: 1, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/api/v1/thread-bindings")) {
      return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
    }
    if (url.includes("/api/v1/briefings")) {
      return Promise.resolve(new Response(JSON.stringify({ jobs: [] }), { status: 200 }));
    }
    if (url.includes("/api/v1/documents")) {
      return Promise.resolve(new Response(JSON.stringify({ documents: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
  });
}

describe("UnifiedFilterBuilder (D7 compact master-detail)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders dual-pane master-detail directly with zero back button and switches panes via click, hover, and Arrow keys", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    installMatchMediaStub(harness.window, false);

    function Harness() {
      const [rules, setRules] = useState<readonly ActiveFilterRule[]>([]);
      return (
        <UnifiedFilterTrigger
          dimensions={MASTER_DETAIL_DIMENSIONS}
          onChangeRules={setRules}
          open
          rules={rules}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      const doc = harness.document;
      expect(doc.querySelector('[data-testid="unified-filter-master-detail"]')).not.toBeNull();
      expect(doc.querySelector('[data-testid="unified-filter-dimensions"]')).not.toBeNull();
      expect(doc.querySelector('[data-testid="unified-filter-values-priority"]')).not.toBeNull();
      expect(doc.body.textContent).not.toContain("All filters");
      expect(doc.querySelector('[aria-label="All filters"]')).toBeNull();

      // Hover switches active dimension without clicking a back button.
      const kindTab = doc.querySelector<HTMLButtonElement>('[data-filter-dimension="kind"]');
      expect(kindTab?.getAttribute("role")).toBe("tab");
      expect(kindTab?.getAttribute("aria-selected")).toBe("false");
      act(() => {
        kindTab?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      expect(doc.querySelector('[data-testid="unified-filter-values-kind"]')).not.toBeNull();
      expect(kindTab?.getAttribute("aria-selected")).toBe("true");

      // Multi-select checkboxes expose role="checkbox" + aria-checked inside role="group" with zero nested buttons.
      const clipOpt = doc.querySelector<HTMLButtonElement>('[data-filter-value="clip"]');
      expect(clipOpt?.getAttribute("role")).toBe("checkbox");
      expect(clipOpt?.getAttribute("aria-checked")).toBe("false");
      expect(clipOpt?.querySelector("button")).toBeNull();
      act(() => {
        clipOpt?.click();
      });
      expect(clipOpt?.getAttribute("aria-checked")).toBe("true");

      // ArrowDown moves roving focus to next dimension tab ("unread").
      dispatchKey(kindTab as Element, "ArrowDown");
      expect(doc.querySelector('[data-testid="unified-filter-values-unread"]')).not.toBeNull();
      expect(doc.querySelector('[data-filter-dimension="unread"]')?.getAttribute("aria-selected")).toBe("true");

      // ArrowUp moves back to "kind".
      const unreadTab = doc.querySelector<HTMLButtonElement>('[data-filter-dimension="unread"]');
      dispatchKey(unreadTab as Element, "ArrowUp");
      expect(doc.querySelector('[data-testid="unified-filter-values-kind"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("supports cross-dimension search with Space multi-toggle, Enter select-and-clear, Escape clear-first, and empty state", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    installMatchMediaStub(harness.window, false);
    let latestRules: readonly ActiveFilterRule[] = [];
    let closedCount = 0;

    function Harness() {
      const [rules, setRules] = useState<readonly ActiveFilterRule[]>([]);
      latestRules = rules;
      return (
        <UnifiedFilterTrigger
          dimensions={MASTER_DETAIL_DIMENSIONS}
          onChangeRules={setRules}
          onOpenChange={(next) => {
            if (!next) closedCount += 1;
          }}
          open
          rules={rules}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      const doc = harness.document;
      const input = doc.querySelector<HTMLInputElement>('[data-testid="unified-filter-search-input"]');
      expect(input).not.toBeNull();

      // Search matches across both "priority" (High) and "kind" (High Note).
      setInputValue(input as HTMLInputElement, "high");
      const listbox = doc.querySelector('[data-testid="unified-filter-search-results"]');
      expect(listbox?.getAttribute("role")).toBe("listbox");
      expect(listbox?.getAttribute("aria-multiselectable")).toBe("true");
      const options = [...doc.querySelectorAll<HTMLButtonElement>("[data-filter-search-option]")];
      expect(options.map((el) => el.getAttribute("data-filter-search-option"))).toEqual([
        "priority:high",
        "kind:high_note",
      ]);
      expect(options[0]?.textContent).toContain("Priority");
      expect(options[1]?.textContent).toContain("Type");
      expect(options[0]?.getAttribute("role")).toBe("option");
      expect(options[0]?.getAttribute("aria-selected")).toBe("false");

      // Hovering a search option must NOT hijack Spacebar typing inside the search input.
      act(() => {
        options[0]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const hoverSpaceEvent = dispatchKey(input as Element, " ");
      expect(hoverSpaceEvent.defaultPrevented).toBe(false);
      expect(latestRules).toEqual([]);

      // IME composition Enter/Escape must not trigger search selection or clear the query.
      const imeEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      act(() => {
        input?.dispatchEvent(imeEnter);
      });
      expect(imeEnter.defaultPrevented).toBe(false);
      expect(latestRules).toEqual([]);
      expect(input?.value).toBe("high");

      // ArrowDown + Space toggles highlighted option without clearing query or closing panel.
      dispatchKey(input as Element, "ArrowDown");
      dispatchKey(input as Element, " ");
      expect(latestRules).toEqual([{ dimensionId: "kind", operator: "is", values: ["high_note"] }]);
      expect(input?.value).toBe("high");
      expect(closedCount).toBe(0);
      expect(
        doc.querySelector('[data-filter-search-option="kind:high_note"]')?.getAttribute("aria-selected"),
      ).toBe("true");

      // Enter selects highlighted match and clears query while keeping panel open.
      dispatchKey(input as Element, "ArrowUp");
      dispatchKey(input as Element, "Enter");
      expect(latestRules).toEqual([
        { dimensionId: "kind", operator: "is", values: ["high_note"] },
        { dimensionId: "priority", operator: "is", values: ["high"] },
      ]);
      expect(input?.value).toBe("");
      expect(closedCount).toBe(0);

      // Escape clears search text without closing panel.
      setInputValue(input as HTMLInputElement, "zzzz_no_match");
      expect(doc.querySelector('[data-testid="unified-filter-search-empty"]')?.textContent).toContain(
        "No matching filters",
      );
      const escEvent = dispatchKey(input as Element, "Escape");
      expect(escEvent.defaultPrevented).toBe(true);
      expect(input?.value).toBe("");
      expect(closedCount).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("preserves allowExclude on boolean dimensions while letting pure boolean dimensions toggle directly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    installMatchMediaStub(harness.window, false);
    let latestRules: readonly ActiveFilterRule[] = [];

    function Harness() {
      const [rules, setRules] = useState<readonly ActiveFilterRule[]>([]);
      latestRules = rules;
      return (
        <UnifiedFilterTrigger
          dimensions={MASTER_DETAIL_DIMENSIONS}
          onChangeRules={setRules}
          open
          rules={rules}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      const doc = harness.document;

      // "unread" has 1 option AND allowExclude: true -> clicking left tab must NOT auto-toggle or lose is_not.
      const unreadTab = doc.querySelector<HTMLButtonElement>('[data-filter-dimension="unread"]');
      act(() => {
        unreadTab?.click();
      });
      expect(latestRules).toEqual([]);
      expect(unreadTab?.getAttribute("data-filter-pure-boolean")).toBeNull();
      expect(doc.querySelector('[data-testid="unified-filter-operator-unread"]')).not.toBeNull();

      const unreadRadio = doc.querySelector<HTMLButtonElement>('[data-filter-value="unread"]');
      expect(unreadRadio?.getAttribute("role")).toBe("radio");
      expect(unreadRadio?.getAttribute("aria-checked")).toBe("false");

      const excludeBtn = doc.querySelector<HTMLButtonElement>(
        '[data-testid="unified-filter-operator-unread"] [data-filter-operator="is_not"]',
      );
      act(() => {
        excludeBtn?.click();
      });
      act(() => {
        unreadRadio?.click();
      });
      expect(latestRules).toEqual([{ dimensionId: "unread", operator: "is_not", values: ["unread"] }]);

      // "pinned_only" has multiple: false, allowExclude: false, 1 option -> one-click toggle from left rail.
      const pinnedTab = doc.querySelector<HTMLButtonElement>('[data-filter-dimension="pinned_only"]');
      expect(pinnedTab?.getAttribute("data-filter-pure-boolean")).toBe("true");
      act(() => {
        pinnedTab?.click();
      });
      expect(latestRules).toEqual([
        { dimensionId: "unread", operator: "is_not", values: ["unread"] },
        { dimensionId: "pinned_only", operator: "is", values: ["pinned"] },
      ]);
      expect(doc.querySelector('[data-testid="unified-filter-operator-pinned_only"]')).toBeNull();
      expect(doc.querySelector('[data-filter-value="pinned"]')?.getAttribute("role")).toBe("checkbox");
      expect(doc.querySelector('[data-filter-value="pinned"]')?.getAttribute("aria-checked")).toBe("true");
    } finally {
      await handle.unmount();
    }
  });

  it("degrades to a bottom Sheet on narrow screens (<640px) without autoFocus on search input", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    installMatchMediaStub(harness.window, true);

    function Harness() {
      const [rules, setRules] = useState<readonly ActiveFilterRule[]>([]);
      return (
        <UnifiedFilterTrigger
          dimensions={MASTER_DETAIL_DIMENSIONS}
          onChangeRules={setRules}
          open
          rules={rules}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      const sheet = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="unified-filter-mobile-sheet"]'),
        { label: "mobile bottom sheet renders" },
      );

      const input = sheet.querySelector<HTMLInputElement>('[data-testid="unified-filter-search-input"]');
      expect(input).not.toBeNull();
      expect(input?.hasAttribute("autofocus")).toBe(false);
      expect(harness.document.activeElement).not.toBe(input);
    } finally {
      await handle.unmount();
    }
  });

  it("configures InboxView filter trigger with align='start' and size='xs' to prevent 272px left-rail overflow", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    installMatchMediaStub(harness.window, false);
    const space = makeTestSpace({ id: asSpaceId("spc_inbox_align"), name: "Inbox", slug: "inbox" });
    const client = createEmptyInboxClient(space);
    const queryClient = createTestQueryClient();

    const handle = await renderWithApp(<InboxView />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const trigger = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="inbox-filter-trigger"]'),
        { label: "inbox filter trigger mounted" },
      );
      expect(trigger.getAttribute("data-filter-align")).toBe("start");
      expect(trigger.getAttribute("data-filter-size")).toBe("xs");
      expect(trigger.getAttribute("data-inkade-size")).toBe("xs");

      act(() => {
        trigger.click();
      });
      const popup = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-popover-align="start"]'),
        { label: "inbox filter popover aligns start" },
      );
      expect(popup.getAttribute("data-popover-align")).toBe("start");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
