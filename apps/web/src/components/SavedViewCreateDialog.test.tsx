/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { toastManager } from "@inkade/ui";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { SavedViewCreateDialog } from "./SavedViewCreateDialog.tsx";

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}


function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function requestBody(body: BodyInit | null | undefined): string {
  return typeof body === "string" ? body : "{}";
}

describe("SavedViewCreateDialog", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("defaults to compact naming with collapsible advanced config, preserves initialDraft, and supports custom name-only mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/saved-views") && init?.method === "POST") {
        requests.push({ url, body: JSON.parse(requestBody(init.body)) as Record<string, unknown> });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "sv_created",
              name: "Research Queue",
              icon: "Bookmark",
              color: "rose",
              displayMode: "board",
              groupByField: "status",
              sortOrder: 10,
              filter: { viewMode: "board", tag: "research" },
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <SavedViewCreateDialog
        existingCount={1}
        initialDraft={{
          displayMode: "board",
          groupByField: "priority",
          tag: "research",
          spaceId: asSpaceId("spc_saved"),
          filterRules: [
            { dimId: "kind", operator: "is_any_of", values: ["article", "clip"] },
            { dimId: "tag", operator: "is_not", values: ["archive"] },
          ],
          searchText: "  needle  ",
          sortRules: [{ field: "title", dir: "asc" }],
          visibleColumns: ["title", "tags"],
          columnWidths: { title: 280 },
        }}
        onOpenChange={(open) => changes.push(open)}
        open
        spaces={[makeTestSpace({ id: asSpaceId("spc_saved"), name: "Saved Space" })]}
      />,
      { container: harness!.container, client },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "saved view form" },
      );
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await Promise.resolve();
      expect(requests).toHaveLength(0);

      // Advanced fields start collapsed by default
      expect(harness!.document.body.querySelectorAll("button[aria-pressed]")).toHaveLength(0);
      const toggleBtn = harness!.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="saved-view-advanced-toggle"]',
      );
      expect(toggleBtn).not.toBeNull();
      click(toggleBtn);

      const nameInput = harness!.document.body.querySelector<HTMLInputElement>("input");
      setInputValue(nameInput!, "  Research Queue  ");

      const colorSwatches = harness!.document.body.querySelectorAll<HTMLButtonElement>(
        "button[aria-pressed]",
      );
      expect(colorSwatches.length).toBeGreaterThan(0);
      click(colorSwatches[1]);

      const comboboxes = harness!.document.body.querySelectorAll<HTMLElement>('[role="combobox"]');
      click(comboboxes[comboboxes.length - 1]);
      const boardOption = await waitForCondition(
        () =>
          [...harness!.document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (option) => option.textContent?.includes("Board"),
          ),
        { label: "board display mode option" },
      );
      act(() => {
        boardOption.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
        boardOption.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
        boardOption.click();
      });

      const inputs = harness!.document.body.querySelectorAll<HTMLInputElement>("input");
      const groupByInput = [...inputs].find(
        (input) => input.placeholder?.toLowerCase().includes("field"),
      );
      if (groupByInput) setInputValue(groupByInput, " status ");

      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => requests.length > 0, { label: "saved view create request" });
      expect(requests[0]!.body.name).toBe("Research Queue");
      expect(requests[0]!.body.displayMode).toBe("board");
      expect(requests[0]!.body.sortOrder).toBe(10);
      expect(requests[0]!.body.filter).toMatchObject({
        viewMode: "board",
        tag: "research",
        query: "needle",
        rules: [
          { dimId: "kind", operator: "is_any_of", values: ["article", "clip"] },
          { dimId: "tag", operator: "is_not", values: ["archive"] },
        ],
      });
      expect(requests[0]!.body.sortRules).toEqual([{ field: "title", dir: "asc" }]);
      expect(requests[0]!.body.visibleColumns).toEqual(["title", "tags"]);
      expect(requests[0]!.body.columnWidths).toEqual({ title: 280 });
      expect(changes).toEqual([]);

      // Task name-only mode hides advanced toggle and passes trimmed name
      const customNames: string[] = [];
      await handle.rerender(
        <SavedViewCreateDialog
          onOpenChange={() => {}}
          onSubmitName={(name) => {
            customNames.push(name);
          }}
          open
        />,
      );
      expect(
        harness!.document.body.querySelector('[data-testid="saved-view-advanced-toggle"]'),
      ).toBeNull();
      const taskInput = harness!.document.body.querySelector<HTMLInputElement>("input")!;
      setInputValue(taskInput, "  Today Focus  ");
      const taskForm = harness!.document.body.querySelector("form")!;
      act(() => {
        taskForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => customNames.length === 1, { label: "task saved view callback" });
      expect(customNames).toEqual(["Today Focus"]);
    } finally {
      await handle.unmount();
    }
  });

  it("shows discard confirmation on dirty Cancel, allows Keep editing, and closes cleanly on Discard without draftKept toast", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastTitles: string[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      if (typeof opts.title === "string") toastTitles.push(opts.title);
      return origAdd(opts);
    }) as typeof toastManager.add;

    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <SavedViewCreateDialog onOpenChange={(next) => changes.push(next)} open spaces={[]} />,
      { container: harness!.container },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "saved view dirty form" },
      );
      const nameInput = form.querySelector<HTMLInputElement>("input")!;
      setInputValue(nameInput, "Draft View");

      const cancelBtn = [...form.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Cancel",
      )!;
      click(cancelBtn);

      const callout = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="saved-view-discard-callout"]'),
        { label: "saved view discard callout" },
      );
      expect(changes).toEqual([]);

      click(callout.querySelector('[data-testid="saved-view-discard-callout-continue"]'));
      expect(harness!.document.body.querySelector('[data-testid="saved-view-discard-callout"]')).toBeNull();
      expect(nameInput.value).toBe("Draft View");

      click(cancelBtn);
      const discardBtn = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="saved-view-discard-callout-discard"]'),
        { label: "saved view discard button" },
      );
      click(discardBtn);
      expect(changes).toEqual([false]);
      expect(nameInput.value).toBe("");
      expect(toastTitles.some((title) => title.toLowerCase().includes("draft kept"))).toBe(false);
    } finally {
      toastManager.add = origAdd;
      await handle.unmount();
    }
  });

  it("locks Cancel and ignores close while submitting, and preserves typed input on prop-reference churn", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <SavedViewCreateDialog
        initialDraft={{ displayMode: "grid", tag: "alpha" }}
        onOpenChange={(open) => changes.push(open)}
        open
        spaces={[]}
      />,
      { container: harness!.container },
    );
    try {
      const input = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>("form input"),
        { label: "saved view name input" },
      );
      setInputValue(input, "My Stable View");
      await handle.rerender(
        <SavedViewCreateDialog
          initialDraft={{ displayMode: "grid", tag: "alpha" }}
          onOpenChange={(open) => changes.push(open)}
          open
          spaces={[]}
        />,
      );
      expect(input.value).toBe("My Stable View");

      await handle.rerender(
        <SavedViewCreateDialog
          initialDraft={{ displayMode: "grid", tag: "alpha" }}
          onOpenChange={(open) => changes.push(open)}
          open
          pendingOverride
          spaces={[]}
        />,
      );
      const cancel = [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Cancel",
      )!;
      expect(cancel.disabled).toBe(true);
      click(cancel);
      const form = harness!.document.body.querySelector("form")!;
      act(() => {
        form.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(changes).toEqual([]);
      expect(
        harness!.document.body.querySelector('[data-testid="saved-view-discard-callout"]'),
      ).toBeNull();
      expect(input.value).toBe("My Stable View");
    } finally {
      await handle.unmount();
    }
  });
  it("replaces a prefilled single tag with the newly committed tag", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/saved-views") && init?.method === "POST") {
        requests.push(JSON.parse(requestBody(init.body)) as Record<string, unknown>);
        return Promise.resolve(
          new Response(JSON.stringify({ id: "sv_tag", name: "Tag View" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const handle = await renderWithApp(
      <SavedViewCreateDialog initialDraft={{ tag: "research" }} onOpenChange={() => {}} open spaces={[]} />,
      { container: harness!.container, client },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "saved view tag form" },
      );
      const nameInput = form.querySelector<HTMLInputElement>("input")!;
      setInputValue(nameInput, "Tag View");
      click(harness!.document.body.querySelector('[data-testid="saved-view-advanced-toggle"]'));

      const tagInput = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>('input[role="combobox"]'),
        { label: "saved view tag chips input" },
      );
      setInputValue(tagInput, "design");
      act(() => {
        tagInput.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => requests.length > 0, { label: "tag saved view request" });
      expect((requests[0]!.filter as { tag?: string }).tag).toBe("design");
    } finally {
      await handle.unmount();
    }
  });

  it("drops stale scalar filter rules when the prefilled tag is cleared", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/saved-views") && init?.method === "POST") {
        requests.push(JSON.parse(requestBody(init.body)) as Record<string, unknown>);
        return Promise.resolve(
          new Response(JSON.stringify({ id: "sv_clear", name: "Cleared View" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const handle = await renderWithApp(
      <SavedViewCreateDialog
        initialDraft={{
          tag: "research",
          filterRules: [{ dimId: "tag", operator: "is", values: ["research"] }],
        }}
        onOpenChange={() => {}}
        open
        spaces={[]}
      />,
      { container: harness!.container, client },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "saved view clear form" },
      );
      const nameInput = form.querySelector<HTMLInputElement>("input")!;
      setInputValue(nameInput, "Cleared View");
      click(harness!.document.body.querySelector('[data-testid="saved-view-advanced-toggle"]'));
      const removeButton = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-slot="tag-pill-remove"]'),
        { label: "saved view tag remove button" },
      );
      click(removeButton);
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => requests.length > 0, { label: "cleared saved view request" });
      const filter = requests[0]!.filter as { readonly tag?: string; readonly rules?: unknown };
      expect(filter.tag).toBeUndefined();
      expect(filter.rules).toBeUndefined();
    } finally {
      await handle.unmount();
    }
  });

  it("preserves untouched multi-select filter rules while reconciling scalar fields", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requests: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/saved-views") && init?.method === "POST") {
        requests.push(JSON.parse(requestBody(init.body)) as Record<string, unknown>);
        return Promise.resolve(
          new Response(JSON.stringify({ id: "sv_multi", name: "Multi View" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const handle = await renderWithApp(
      <SavedViewCreateDialog
        initialDraft={{
          filterRules: [
            { dimId: "tag", operator: "is_any_of", values: ["alpha", "beta"] },
            { dimId: "pinned", operator: "is", values: ["unpinned"] },
          ],
        }}
        onOpenChange={() => {}}
        open
        spaces={[]}
      />,
      { container: harness!.container, client },
    );
    try {
      const form = await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "saved view multi form" },
      );
      setInputValue(form.querySelector<HTMLInputElement>("input")!, "Multi View");
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(() => requests.length > 0, { label: "multi saved view request" });
      const filter = requests[0]!.filter as { readonly rules?: readonly unknown[] };
      expect(filter.rules).toEqual([
        { dimId: "tag", operator: "is_any_of", values: ["alpha", "beta"] },
        { dimId: "pinned", operator: "is", values: ["unpinned"] },
      ]);
    } finally {
      await handle.unmount();
    }
  });

});
