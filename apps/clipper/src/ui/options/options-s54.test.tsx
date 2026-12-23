import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId, type Space } from "@inkade/core";
import { initInkadeI18n, zhCN } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useForm } from "react-hook-form";
import { DEFAULT_CLIPPER_SETTINGS } from "../../shared/storage/settings.ts";
import { PopupAiSummarySection } from "../popup/PopupAiSummarySection.tsx";
import { usePopupStore } from "../stores/popup-store.ts";
import { OptionsAiSection } from "./OptionsAiSection.tsx";
import { OptionsAppearanceSection } from "./OptionsAppearanceSection.tsx";
import { OptionsCaptureSection } from "./OptionsCaptureSection.tsx";
import { OptionsSitesSection } from "./OptionsSitesSection.tsx";
import { INITIAL_CAPTURE_SETTINGS, type OptionsCaptureSettings } from "./options-schemas.ts";
import type { AiFormValues } from "./useOptionsQueueAndAi.ts";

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

function setupDom() {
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

const SAMPLE_SPACES: readonly Space[] = [
  {
    id: asSpaceId("spc_valid"),
    workspaceId: asWorkspaceId("ws_1"),
    parentId: null,
    name: "Reading Room",
    slug: "reading-room",
    icon: null,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
];

function AiSectionHarness(): React.ReactElement {
  const form = useForm<AiFormValues>({
    defaultValues: {
      aiEnabled: false,
      aiKind: "openai-compatible",
      aiBaseUrl: "https://api.example.com/v1",
      aiModel: "gpt-test",
      aiApiKey: "",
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

describe("Stage 5.4 options and popup AI polish (C15-C18)", () => {
  let dom: ReturnType<typeof setupDom> | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    dom = setupDom();
    root = createRoot(dom.container);
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    dom?.cleanup();
    dom = null;
  });

  test("C15: OptionsAppearanceSection shows extension-only scope note and resets appearance to defaults", () => {
    const patches: Partial<OptionsCaptureSettings>[] = [];
    const previewSkinCleared: Array<string | null> = [];
    const previewIconCleared: Array<string | null> = [];

    act(() => {
      root?.render(
        <OptionsAppearanceSection
          capture={{
            ...INITIAL_CAPTURE_SETTINGS,
            surfaceTheme: "dark",
            accentPreset: "indigo",
          }}
          onPreviewIconPackChange={(v) => previewIconCleared.push(v)}
          onPreviewSkinChange={(v) => previewSkinCleared.push(v)}
          onSkinMenuOpenChange={() => undefined}
          onUpdatePatch={(p) => patches.push(p)}
          previewIconPackPreference={null}
          previewSkinId={null}
          skinMenuOpen={false}
        />,
      );
    });

    expect(dom!.container.textContent).toContain(zhCN.clipper.appearanceScopeNote);
    const resetBtn = dom!.container.querySelector<HTMLButtonElement>(
      '[data-testid="appearance-reset-btn"]',
    );
    expect(resetBtn).not.toBeNull();
    expect(resetBtn?.disabled).toBe(false);

    act(() => {
      resetBtn?.click();
    });
    expect(previewSkinCleared).toEqual([null]);
    expect(previewIconCleared).toEqual([null]);
    expect(patches).toEqual([
      {
        surfaceTheme: DEFAULT_CLIPPER_SETTINGS.surfaceTheme,
        accentPreset: DEFAULT_CLIPPER_SETTINGS.accentPreset,
        uiSkinId: DEFAULT_CLIPPER_SETTINGS.uiSkinId,
        iconPackPreference: DEFAULT_CLIPPER_SETTINGS.iconPackPreference,
      },
    ]);
  });

  test("C16: OptionsCaptureSection shows auto-save note, next-save preview, and warns on invalid default space", () => {
    const patches: Partial<OptionsCaptureSettings>[] = [];
    act(() => {
      root?.render(
        <OptionsCaptureSection
          capture={{
            ...INITIAL_CAPTURE_SETTINGS,
            defaultSpaceId: asSpaceId("spc_revoked"),
            defaultTags: ["research"],
          }}
          onUpdatePatch={(p) => patches.push(p)}
          spaces={SAMPLE_SPACES}
          tagSuggestions={[]}
        />,
      );
    });

    const text = dom!.container.textContent ?? "";
    expect(text).toContain(zhCN.clipper.optionsCaptureAutoSaveNote);
    expect(dom!.container.querySelector('[data-testid="capture-next-save-preview"]')).not.toBeNull();
    expect(text).toContain("#research");

    const warning = dom!.container.querySelector('[data-testid="invalid-default-space-warning"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("spc_revoked");

    const clearBtn = Array.from(warning!.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes(zhCN.clipper.optionsDefaultSpaceClearBtn),
    );
    expect(clearBtn).toBeDefined();
    act(() => {
      clearBtn?.click();
    });
    expect(patches).toEqual([{ defaultSpaceId: "" }]);
  });

  test("C17: OptionsSitesSection distinguishes invalid URL vs generic fallback, collapses low-level details, and toggles mute + re-tests", () => {
    const patches: Partial<OptionsCaptureSettings>[] = [];
    const openedTemplates: string[] = [];

    act(() => {
      root?.render(
        <OptionsSitesSection
          capture={INITIAL_CAPTURE_SETTINGS}
          onOpenTemplate={(id) => openedTemplates.push(id)}
          onUpdatePatch={(p) => patches.push(p)}
        />,
      );
    });

    const input = dom!.container.querySelector<HTMLInputElement>(
      '[data-testid="sites-inspector-input"]',
    )!;
    const setValue = (val: string) => {
      const desc = Object.getOwnPropertyDescriptor(
        dom!.container.ownerDocument.defaultView!.HTMLInputElement.prototype,
        "value",
      );
      act(() => {
        desc?.set?.call(input, val);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    // Matched site leads with human-first summary and jump button
    expect(dom!.container.textContent).toContain(zhCN.clipper.sitesInspectorWhatTitle);
    const advToggle = dom!.container.querySelector<HTMLButtonElement>(
      '[data-testid="sites-inspector-advanced-toggle"]',
    );
    expect(advToggle?.getAttribute("aria-expanded")).toBe("false");

    const jumpBtn = dom!.container.querySelector<HTMLButtonElement>(
      '[data-testid="sites-inspector-jump-template"]',
    );
    expect(jumpBtn).not.toBeNull();
    act(() => {
      jumpBtn?.click();
    });
    expect(openedTemplates).toHaveLength(1);

    const muteBtn = dom!.container.querySelector<HTMLButtonElement>(
      '[data-testid="sites-inspector-toggle-mute"]',
    );
    act(() => {
      muteBtn?.click();
    });
    expect(patches).toEqual([{ disabledToolbarDomains: ["zhuanlan.zhihu.com"] }]);

    // Generic fallback URL is valid and clearly labeled generic (not invalid)
    setValue("https://unknown-blog.example.org/post/1");
    expect(dom!.container.querySelector('[data-testid="sites-inspector-generic-notice"]')).not.toBeNull();
    expect(dom!.container.querySelector('[data-testid="sites-inspector-invalid-url"]')).toBeNull();

    // Invalid URL renders invalid-url state
    setValue("not a valid url");
    expect(dom!.container.querySelector('[data-testid="sites-inspector-invalid-url"]')).not.toBeNull();

    // Unmuting a site blocked by a wildcard rule removes the wildcard and shows feedback
    const wildcardPatches: Partial<OptionsCaptureSettings>[] = [];
    act(() => {
      root?.render(
        <OptionsSitesSection
          capture={{
            ...INITIAL_CAPTURE_SETTINGS,
            disabledToolbarDomains: ["*.zhihu.com"],
          }}
          onUpdatePatch={(p) => wildcardPatches.push(p)}
        />,
      );
    });
    const wildcardInput = dom!.container.querySelector<HTMLInputElement>(
      '[data-testid="sites-inspector-input"]',
    )!;
    const valueDesc = Object.getOwnPropertyDescriptor(
      dom!.container.ownerDocument.defaultView!.HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      valueDesc?.set?.call(wildcardInput, "https://zhuanlan.zhihu.com/p/123456");
      wildcardInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const unmuteBtn = dom!.container.querySelector<HTMLButtonElement>(
      '[data-testid="sites-inspector-toggle-mute"]',
    );
    act(() => {
      unmuteBtn?.click();
    });
    expect(wildcardPatches).toEqual([{ disabledToolbarDomains: [] }]);
    expect(dom!.container.querySelector('[data-testid="sites-inspector-unmuted-feedback"]')?.textContent).toContain("*.zhihu.com");
  });

  test("C18: OptionsAiSection clarifies local vs workspace AI boundary and PopupAiSummarySection shows editable hint + remove", () => {
    act(() => {
      root?.render(<AiSectionHarness />);
    });
    const aiText = dom!.container.textContent ?? "";
    expect(aiText).toContain(zhCN.clipper.aiLocalBoundaryTitle);
    expect(aiText).toContain(zhCN.clipper.aiToggleScopeNote);
    expect(aiText).toContain(zhCN.clipper.aiOutboundScopeNote);

    usePopupStore.setState({ aiSummaryText: "Draft summary", clipMode: "client-dom" });
    act(() => {
      root?.render(<PopupAiSummarySection />);
    });
    expect(dom!.container.textContent).toContain(zhCN.clipper.aiSummaryEditableHint);
    const removeBtn = dom!.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zhCN.common.remove}"]`,
    );
    expect(removeBtn).not.toBeNull();
    act(() => {
      removeBtn?.click();
    });
    expect(usePopupStore.getState().aiSummaryText).toBe("");
  });
});
