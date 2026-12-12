import { beforeAll, describe, expect, test } from "bun:test";
import React from "react";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let DocumentEditHeader: React.ComponentType<{
  readonly title: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly syncLabel: string;
  readonly onDone: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onOpenMore: () => void;
}>;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DocumentEditHeader = (await import("./DocumentEditChrome.tsx")).DocumentEditHeader;
});

function buildHeader(options: {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
}): React.ReactElement {
  return (
    <DocumentEditHeader
      canRedo={options.canRedo}
      canUndo={options.canUndo}
      onDone={() => undefined}
      onOpenMore={() => undefined}
      onRedo={options.onRedo}
      onUndo={options.onUndo}
      syncLabel="Synced"
      title="Outline"
    />
  );
}

async function renderHeader(
  options: Parameters<typeof buildHeader>[0],
): Promise<RenderedMobileScreen> {
  activeScreen = await renderMobileScreen(buildHeader(options));
  return activeScreen;
}

async function unmountActiveScreen(): Promise<void> {
  if (!activeScreen) return;
  const screen = activeScreen;
  activeScreen = null;
  await screen.unmount();
}

describe("native document edit chrome owns the only outline history commands", () => {
  test("renders exactly one undo and one redo control and forwards one command per press", async () => {
    let undoCalls = 0;
    let redoCalls = 0;
    const screen = await renderHeader({
      canRedo: true,
      canUndo: true,
      onRedo: () => {
        redoCalls += 1;
      },
      onUndo: () => {
        undoCalls += 1;
      },
    });

    try {
      const undoButtons = screen.container.querySelectorAll('[data-testid="doc-edit-undo-btn"]');
      const redoButtons = screen.container.querySelectorAll('[data-testid="doc-edit-redo-btn"]');
      expect(undoButtons.length).toBe(1);
      expect(redoButtons.length).toBe(1);

      const undoButton = screen.getByTestId("doc-edit-undo-btn") as HTMLButtonElement;
      const redoButton = screen.getByTestId("doc-edit-redo-btn") as HTMLButtonElement;
      expect(undoButton.disabled).toBe(false);
      expect(redoButton.disabled).toBe(false);

      await screen.press(undoButton);
      // One press is exactly one history command: no double dispatch from the native chrome.
      expect(undoCalls).toBe(1);
      await screen.press(redoButton);
      expect(redoCalls).toBe(1);
      expect(undoCalls).toBe(1);
    } finally {
      await unmountActiveScreen();
    }
  });

  test("disables the host undo/redo pair while the canvas reports an empty history", async () => {
    let undoCalls = 0;
    let redoCalls = 0;
    const screen = await renderHeader({
      canRedo: false,
      canUndo: false,
      onRedo: () => {
        redoCalls += 1;
      },
      onUndo: () => {
        undoCalls += 1;
      },
    });

    try {
      const undoButton = screen.getByTestId("doc-edit-undo-btn") as HTMLButtonElement;
      const redoButton = screen.getByTestId("doc-edit-redo-btn") as HTMLButtonElement;
      expect(undoButton.disabled).toBe(true);
      expect(redoButton.disabled).toBe(true);
      expect(undoButton.getAttribute("aria-disabled")).toBe("true");
      expect(redoButton.getAttribute("aria-disabled")).toBe("true");

      await screen.press(undoButton);
      await screen.press(redoButton);
      expect(undoCalls).toBe(0);
      expect(redoCalls).toBe(0);
    } finally {
      await unmountActiveScreen();
    }
  });
});
