import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createLazyNamedLoader } from "../../router/lazy-named.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { LazyDialogGate, ShellDialogsRegistry, type ShellUnsavedBlockerState } from "./ShellDialogsRegistry.tsx";

function createRegistryRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = ["/settings", "/daily", "/library", "/search", "/docs/$docId"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function blocker(overrides: Partial<ShellUnsavedBlockerState> = {}): ShellUnsavedBlockerState {
  return {
    blocked: false,
    hasSaveAndLeave: true,
    leavingSavePending: false,
    onDiscardAndLeave: () => {},
    onKeepEditing: () => {},
    onSaveAndLeave: () => {},
    ...overrides,
  };
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("ShellDialogsRegistry", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.setState({
      commandOpen: false,
      onboardingOpen: false,
      quickCaptureOpen: false,
      settingsModalOpen: false,
      shortcutsOpen: false,
      briefingsDialogOpen: false,
    });
  });

  it("renders the unsaved changes blocker and routes keep/discard/save actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const router = createRegistryRouter(
      <ShellDialogsRegistry
        unsavedBlocker={blocker({
          blocked: true,
          confirmMessage: "Custom unsaved message",
          onDiscardAndLeave: () => calls.push("discard"),
          onKeepEditing: () => calls.push("keep"),
          onSaveAndLeave: () => calls.push("save"),
        })}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[role="alertdialog"]'),
        { label: "unsaved alert dialog" },
      );
      expect(dialog.textContent).toContain("Custom unsaved message");
      const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
      click(buttons.find((button) => button.textContent?.trim() === "Keep Editing"));
      click(buttons.find((button) => button.textContent?.trim() === "Discard Changes"));
      click(buttons.find((button) => button.textContent?.trim() === "Save & Leave"));
      expect(calls).toEqual(["keep", "discard", "save"]);
    } finally {
      await handle.unmount();
    }
  });

  it("opens the global Briefings dialog from the shell store", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    useWorkspaceShellStore.getState().setBriefingsDialogOpen(true);
    const router = createRegistryRouter(<ShellDialogsRegistry unsavedBlocker={blocker()} />);
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const panel = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="briefings-panel"]'),
        { label: "global briefings dialog" },
      );
      expect(panel.textContent).toContain("Quick Presets");
      expect(panel.textContent).toContain("Daily 18:00 Task Focus Briefing");
    } finally {
      await handle.unmount();
    }
  });

  it("opens onboarding and command dialogs from shell store state", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    useWorkspaceShellStore.getState().setOnboardingOpen(true);
    useWorkspaceShellStore.getState().setCommandOpen(true);
    const router = createRegistryRouter(
      <ShellDialogsRegistry unsavedBlocker={blocker()} />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-slot="onboarding-guide-card"]'),
        { label: "onboarding guide dialog" },
      );
      expect(harness.document.body.textContent).toContain("Getting Started");
      expect(harness.document.body.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("C-P1-44: LazyDialogGate closes dialog, notifies error, and resets cached lazy loader so reopening retries cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let importAttempts = 0;
    const loader = createLazyNamedLoader(() => {
      importAttempts += 1;
      if (importAttempts === 1) {
        return Promise.reject(new Error("Offline chunk load failed"));
      }
      return Promise.resolve({
        RecoveredDialog: () => <div data-testid="recovered-lazy-dialog">Recovered</div>,
      });
    }, "RecoveredDialog");

    const errors: unknown[] = [];
    const origError = inkadeNotifier.error.bind(inkadeNotifier);
    inkadeNotifier.error = (title, err) => {
      errors.push({ title, err });
      return "err_toast";
    };

    let openState = true;
    const origConsoleError = console.error;
    console.error = () => {};
    const makeNode = (open: boolean) => {
      const LazyComp = loader.get();
      return (
        <LazyDialogGate
          onOpenChange={(next) => {
            openState = next;
          }}
          onResetLazy={loader.reset}
          open={open}
        >
          <LazyComp />
        </LazyDialogGate>
      );
    };

    const handle = await renderWithApp(makeNode(true), { container: harness.container });
    try {
      await waitForCondition(() => !openState && errors.length === 1, {
        label: "first lazy chunk rejection closes dialog and fires error toast",
      });
      expect(importAttempts).toBe(1);

      await handle.rerender(makeNode(false));
      await handle.rerender(makeNode(true));
      const recovered = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="recovered-lazy-dialog"]'),
        { label: "reopening after reset re-imports chunk and renders recovered component" },
      );
      expect(importAttempts).toBe(2);
      expect(recovered.textContent).toBe("Recovered");
    } finally {
      console.error = origConsoleError;
      inkadeNotifier.error = origError;
      await handle.unmount();
    }
  });
});
