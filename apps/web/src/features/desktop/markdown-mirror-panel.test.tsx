import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import type { MarkdownMirrorConfigState } from "./mirror-config.ts";
import { MarkdownMirrorPanel } from "./MarkdownMirrorPanel.tsx";

interface FakeTauriInvocation {
  readonly command: string;
  readonly args?: Record<string, unknown> | undefined;
}

interface FakeTauriHost {
  readonly invocations: FakeTauriInvocation[];
  cleanup(): void;
}

/** Minimal Tauri v2 bridge: only the desktop-native commands this surface calls. */
function installFakeTauriHost(pickedDirectory: string): FakeTauriHost {
  const invocations: FakeTauriInvocation[] = [];
  const invoke = (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    invocations.push({ command, args });
    if (command === "pick_directory") return Promise.resolve(pickedDirectory);
    return Promise.resolve(null);
  };
  Object.defineProperty(globalThis, "__TAURI__", {
    configurable: true,
    writable: true,
    value: { core: { invoke } },
  });
  return {
    invocations,
    cleanup: () => {
      delete (globalThis as Record<string, unknown>).__TAURI__;
    },
  };
}

const BASE_CONFIG: MarkdownMirrorConfigState = {
  enabled: false,
  intervalMinutes: "15",
  targetDir: "",
};

describe("MarkdownMirrorPanel desktop escape hatch", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;
  let host: FakeTauriHost | null = null;

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    host?.cleanup();
    host = null;
    harness?.cleanup();
    harness = null;
  });

  it("offers a one-click mirror switch and a native folder picker with an absolute path", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    host = installFakeTauriHost("/Users/test/Markdown Notes");
    const changes: MarkdownMirrorConfigState[] = [];
    const config = { ...BASE_CONFIG, targetDir: "/Users/test/Inkade" };

    mounted = await renderWithApp(
      <MarkdownMirrorPanel
        bare
        config={config}
        onConfigChange={(next) => changes.push(next)}
        onRunMirrorNow={() => undefined}
        support="desktop"
      />,
      { container: harness.container },
    );

    const escapeHatch = harness.container.querySelector<HTMLElement>(
      '[data-testid="mirror-escape-hatch"]',
    );
    expect(escapeHatch).not.toBeNull();
    expect(escapeHatch?.getAttribute("data-enabled")).toBe("false");

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="mirror-escape-enable-btn"]')
        ?.click();
    });
    expect(changes.at(-1)?.enabled).toBe(true);

    const chooseButton = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="mirror-choose-dir-btn"]',
    );
    expect(chooseButton).not.toBeNull();
    act(() => {
      chooseButton?.click();
    });

    await waitForCondition(
      () => changes.some((change) => change.targetDir === "/Users/test/Markdown Notes"),
      { label: "picked directory written into the mirror config" },
    );
    expect(host.invocations.some((entry) => entry.command === "pick_directory")).toBe(true);
    // Web builds keep the honest export surface: no picker affordance exists without the bridge.
    expect(harness.container.querySelector('[data-testid="mirror-choose-dir-unavailable"]')).toBeNull();
  });

  it("keeps the honest Web export surface with no mirror switch or picker", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    mounted = await renderWithApp(
      <MarkdownMirrorPanel
        bare
        config={BASE_CONFIG}
        onExportSnapshot={() => undefined}
        support="web"
      />,
      { container: harness.container },
    );

    expect(harness.container.querySelector('[data-testid="mirror-escape-hatch"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="mirror-enable-switch"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="mirror-choose-dir-btn"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="mirror-web-notice"]')).not.toBeNull();
  });
});
