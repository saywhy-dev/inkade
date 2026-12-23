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
import {
  clearPickedMirrorHandles,
  getPickedMirrorHandle,
  runDesktopMarkdownMirror,
} from "./mirror-desktop-runner.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { MarkdownMirrorPanel } from "./MarkdownMirrorPanel.tsx";
import { formatTimestamp } from "../shell/dates.ts";

interface FakeTauriInvocation {
  readonly command: string;
  readonly args?: Record<string, unknown> | undefined;
}

interface FakeTauriHost {
  readonly invocations: FakeTauriInvocation[];
  cleanup(): void;
}

/** Minimal Tauri v2 internals bridge (`withGlobalTauri: false`): no global `__TAURI__`. */
function installFakeTauriHost(pickedDirectory: string, handle: string): FakeTauriHost {
  const invocations: FakeTauriInvocation[] = [];
  const invoke = (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    invocations.push({ command, args });
    if (command === "pick_directory") return Promise.resolve({ path: pickedDirectory, handle });
    return Promise.resolve(null);
  };
  Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
    configurable: true,
    writable: true,
    value: { invoke },
  });
  return {
    invocations,
    cleanup: () => {
      delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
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
    await clearPickedMirrorHandles();
    harness?.cleanup();
    harness = null;
  });

  it("offers a one-click mirror switch and a native folder picker without arbitrary text input", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    host = installFakeTauriHost("/Users/test/Markdown Notes", "mph_panel_handle");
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

    // Arbitrary typed path input is removed; only the read-only display and native picker remain.
    expect(harness.container.querySelector('input[aria-label="Target Mirror Folder"]')).toBeNull();
    expect(harness.container.querySelector('input[type="text"]')).toBeNull();
    expect(
      harness.container.querySelector('[data-testid="mirror-target-dir-display"]')?.textContent,
    ).toBe("/Users/test/Inkade");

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
    expect(getPickedMirrorHandle("/Users/test/Markdown Notes")).toBe("mph_panel_handle");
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

  it("refuses to run desktop mirroring for an unpicked target directory path", async () => {
    host = installFakeTauriHost("/Users/test/Picked", "mph_unused");
    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}")));
    const rejection = await runDesktopMarkdownMirror({
      client,
      spaces: [],
      targetDir: "/Users/test/TypedArbitraryPath",
    }).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toMatch(/native folder picker/i);
    expect(host.invocations).toEqual([]);
  });

  it("clearPickedMirrorHandles invokes mirror_clear_authorized_state on the Tauri host", async () => {
    host = installFakeTauriHost("/Users/test/Picked", "mph_clear_test");
    await clearPickedMirrorHandles();
    expect(
      host.invocations.some((entry) => entry.command === "mirror_clear_authorized_state"),
    ).toBe(true);
  });

  it("formats lastMirroredAt and exportedAt with local-full instead of raw ISO strings", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const rawIso = "2026-12-07T02:03:04.000Z";
    const expectedFormatted = formatTimestamp(rawIso, { variant: "local-full" });

    mounted = await renderWithApp(
      <MarkdownMirrorPanel
        bare
        config={BASE_CONFIG}
        lastMirroredAt={rawIso}
        support="desktop"
      />,
      { container: harness.container },
    );
    const desktopLastRun = harness.container.querySelector('[data-testid="mirror-last-run"]')?.textContent ?? "";
    expect(desktopLastRun).toContain(expectedFormatted);
    expect(desktopLastRun).not.toContain(rawIso);
    await mounted.unmount();

    mounted = await renderWithApp(
      <MarkdownMirrorPanel
        bare
        config={BASE_CONFIG}
        lastExport={{
          mode: "full",
          seq: 4,
          documentCount: 3,
          fileCount: 5,
          exportedAt: rawIso,
          changed: true,
        }}
        support="web"
      />,
      { container: harness.container },
    );
    const webLastRun = harness.container.querySelector('[data-testid="mirror-last-run"]')?.textContent ?? "";
    expect(webLastRun).toContain(expectedFormatted);
    expect(webLastRun).not.toContain(rawIso);
  });
});
