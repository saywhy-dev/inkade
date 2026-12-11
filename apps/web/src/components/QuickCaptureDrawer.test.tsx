import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
} from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { QuickCaptureDrawer, type QuickCapturePrefill } from "./QuickCaptureDrawer.tsx";

function createCaptureRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/docs/$docId", "/docs/new", "/daily", "/inbox", "/library", "/tasks", "/space/$spaceId"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function findButton(scope: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label,
  );
}

function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    // Native setter bypasses React's value tracker so the controlled input really re-renders.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const MODE_TABS = ["Note", "Task", "Daily", "Save to Inbox"] as const;

describe("QuickCaptureDrawer (UnifiedCreationComposer)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  async function renderDrawer(options: {
    readonly prefill?: QuickCapturePrefill | null;
    readonly onOpenChange?: (open: boolean) => void;
  } = {}) {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={options.onOpenChange ?? (() => undefined)}
        open
        prefill={options.prefill ?? null}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    const dialog = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
      { label: "quick capture dialog" },
    );
    return { handle, dialog };
  }

  it("renders the four creation modes and preselects Note from a space prefill", async () => {
    const { handle, dialog } = await renderDrawer({
      prefill: { title: "Prefilled title", text: "Prefilled body", target: "space" },
    });
    try {
      expect(dialog.textContent).toContain("Quick Capture");
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([...MODE_TABS]);
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
      // Note/Task modes expose a borderless title input; Daily/Inbox go straight to the canvas.
      expect(dialog.querySelector('[data-testid="quick-capture-title-input"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-composer"]')).not.toBeNull();
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).not.toBeNull();

      click(tabs[2]);
      expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
      expect(dialog.querySelector('[data-testid="quick-capture-title-input"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("keeps the typed title when switching modes (lossless draft across tabs)", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { target: "space" } });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput).not.toBeNull();
      typeInto(titleInput!, "Draft that must survive");

      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[1]);
      const taskTitle = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(taskTitle?.value).toBe("Draft that must survive");

      click(tabs[2]);
      click(tabs[0]);
      const restoredTitle = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(restoredTitle?.value).toBe("Draft that must survive");
    } finally {
      await handle.unmount();
    }
  });

  it("switches to the Inbox clip tab, reveals the URL field, and toggles tags/voice", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { target: "space", text: "Body" } });
    try {
      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[3]);
      expect(tabs[3]?.getAttribute("aria-selected")).toBe("true");
      // Inbox mode keeps the CLI clip copy but stays progressive: the URL field is chip-revealed.
      expect(dialog.querySelector('input[placeholder="https://..."]')).toBeNull();

      click(findButton(dialog, "Add tags"));
      expect(dialog.querySelector('input[placeholder*="idea"]')).not.toBeNull();

      // The URL chip toggles the inline URL field on/off without dropping the Inbox mode.
      click(findButton(dialog, "Add URL"));
      expect(dialog.querySelector('input[placeholder="https://..."]')).not.toBeNull();
      click(findButton(dialog, "Add URL"));
      expect(dialog.querySelector('input[placeholder="https://..."]')).toBeNull();

      const voiceToggle = dialog.querySelector<HTMLButtonElement>('[data-testid="quick-capture-voice-toggle"]');
      click(voiceToggle);
      expect(
        await waitForCondition(
          () => harness!.document.body.querySelector('[data-testid="voice-capture-bar"]'),
          { label: "voice capture bar" },
        ),
      ).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("closes through the top-bar close affordance and reports the new state", async () => {
    const changes: boolean[] = [];
    const { handle, dialog } = await renderDrawer({ onOpenChange: (open) => changes.push(open) });
    try {
      const cancel = findButton(dialog, "Cancel");
      click(cancel);
      expect(changes).toContain(false);
    } finally {
      await handle.unmount();
    }
  });

  it("hides space picker in inbox mode, omits raw URL duplication, and restores title focus on create-more", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const createdTasks: string[] = [];
    const client = createTestInkadeClient();
    client.tasks.create = (input) => {
      createdTasks.push(input.title ?? "");
      return Promise.resolve({
        node: makeTestNode({ contentMarkdown: input.title ?? "", checked: false }),
        document: makeTestDoc(),
      });
    };

    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        prefill={{ target: "task", sourceUrl: "https://example.com/craft/article" }}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );

      // URL banner keeps domain badge without repeating the raw URL text outside the input.
      expect(dialog.textContent).toContain("example.com");
      expect(dialog.textContent).not.toContain("https://example.com/craft/article");
      expect(dialog.querySelector('[data-testid="quick-capture-more-actions"]')).not.toBeNull();
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn?.textContent).not.toContain("⌘⏎");

      const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[3]);
      expect(dialog.querySelector('[data-testid="quick-capture-space-picker"]')).toBeNull();

      click(tabs[1]);
      const createMoreSwitch = dialog.querySelector<HTMLElement>("#quick-capture-create-more");
      click(createMoreSwitch);

      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      typeInto(titleInput!, "Task one");
      click(submitBtn);

      await waitForCondition(() => (createdTasks.length === 1 ? true : null), { label: "task created" });
      await waitForCondition(
        () => (harness!.document.activeElement === titleInput && titleInput?.value === "" ? true : null),
        { label: "title input refocused after create-more" },
      );
      expect(createdTasks).toEqual(["Task one"]);
    } finally {
      await handle.unmount();
    }
  });

  it("uses distinct title vs body placeholders in task mode and deepens dialog backdrop scrim", async () => {
    const { handle, dialog } = await renderDrawer({ prefill: { target: "task" } });
    try {
      const titleInput = dialog.querySelector<HTMLInputElement>('[data-testid="quick-capture-title-input"]');
      expect(titleInput?.getAttribute("placeholder")).toBe("What needs to be done?");

      const composer = dialog.querySelector<HTMLElement>('[data-testid="quick-capture-composer"]');
      expect(composer).not.toBeNull();
      const placeholderHolder = composer!.querySelector<HTMLElement>("[data-placeholder]");
      expect(placeholderHolder?.getAttribute("data-placeholder")).toBe("Add details, context, or sub-steps…");
      expect(placeholderHolder?.getAttribute("data-placeholder")).not.toBe(
        titleInput?.getAttribute("placeholder"),
      );

      const backdrop = harness!.document.body.querySelector<HTMLElement>('[data-slot="dialog-backdrop"]');
      expect(dialog.getAttribute("style") ?? backdrop?.getAttribute("style") ?? "").toContain(
        "rgb(0 0 0 / 0.45)",
      );
    } finally {
      await handle.unmount();
    }
  });
});
