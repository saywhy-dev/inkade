import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import { JSDOM } from "jsdom";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { localizeBuiltinTemplateName } from "../shared/template-display.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { derivePopupClipViewModel } from "./derivePopupClipViewModel.ts";
import { PopupClipForm } from "./PopupClipForm.tsx";

const SAMPLE_ARTICLE = makeSampleArticle();
const SAMPLE_SPACE = {
  id: asSpaceId("spc_popup"),
  workspaceId: asWorkspaceId("ws_popup"),
  parentId: null,
  slug: "popup",
  name: "Popup Space",
  icon: null,
  color: null,
  defaultKind: null,
  guidanceDocId: null,
  sortOrder: 0,
  archivedAt: null,
  createdAt: "2026-12-09T09:00:00.000Z",
  updatedAt: "2026-12-09T09:00:00.000Z",
};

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

function parentDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : ".";
}

let isoLayoutEffectPatched = false;

/**
 * `@base-ui/utils/useIsoLayoutEffect` snapshots `typeof document` at module load, which happens
 * before JSDOM exists in this process. Re-resolve it per call so Base UI can mount in-process.
 */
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
  const previous = new Map<string, PropertyDescriptor | undefined>(DOM_GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const matchMedia = (query: string): MediaQueryList =>
    ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }) as MediaQueryList;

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
        if (descriptor) {
          Object.defineProperty(globalThis, key, descriptor);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
      dom.window.close();
    },
  };
}

function setAiProvider(provider: {
  readonly enabled: boolean;
  readonly model: string;
  readonly apiKey: string;
}): void {
  const settings = useClipperSettingsStore.getState().settings;
  useClipperSettingsStore.setState({
    settings: {
      ...settings,
      serverUrl: "",
      token: "",
      aiProvider: { ...settings.aiProvider, ...provider },
    },
  });
}

describe("@inkade/clipper PopupClipForm 1-key default state", () => {
  let root: Root | null = null;
  let env: DomEnv | null = null;

  function renderForm(): HTMLElement {
    env = installDomEnv();
    root = createRoot(env.container);
    act(() => {
      root?.render(
        <PopupClipForm
          isConfigured
          draftRestored={false}
          tagsInputRef={{ current: null }}
          onMarkEdited={() => undefined}
          onTriggerTabUi={() => undefined}
          onSelectTemplate={() => undefined}
          onRunAiEnrich={() => undefined}
          onClipPage={() => undefined}
        />,
      );
    });
    return env.container;
  }

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    patchBaseUiIsoLayoutEffect();
    setAiProvider({ enabled: false, model: "", apiKey: "" });
    usePopupStore.setState({
      extraction: { status: "ready", article: SAMPLE_ARTICLE },
      spaces: [SAMPLE_SPACE],
      title: SAMPLE_ARTICLE.title,
      spaceId: SAMPLE_SPACE.id,
      existingLookup: null,
      submittingClip: false,
      showAdvanced: false,
      status: null,
    });
  });

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    // TipTap destroys ProseMirror views one microtask after unmount; keep JSDOM alive until then.
    await new Promise((resolve) => setTimeout(resolve, 0));
    env?.cleanup();
    env = null;
  });

  test("opens folded onto title + Space + one primary clip button", () => {
    const container = renderForm();

    expect(container.querySelector("#clip-title")).not.toBeNull();
    expect(container.querySelector("#clip-space")).not.toBeNull();
    const submit = container.querySelector<HTMLButtonElement>("#clip-primary-submit");
    expect(submit).not.toBeNull();
    expect(submit?.disabled).toBe(false);

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="clip-details-toggle"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    const panel = container.querySelector('[data-testid="clip-details-panel"]');
    expect(panel?.closest('[data-slot="grid-disclosure"]')?.getAttribute("data-open")).toBe("false");
    expect(container.querySelector('[data-testid="clip-body-tabs"]')).toBeNull();
  });

  test("one tap reveals template, tags, body tabs and advanced switches", () => {
    const container = renderForm();

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="clip-details-toggle"]')!;
    act(() => {
      toggle.click();
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const panel = container.querySelector('[data-testid="clip-details-panel"]');
    expect(panel?.closest('[data-slot="grid-disclosure"]')?.getAttribute("data-open")).toBe("true");
    expect(container.querySelector("#clip-template")).not.toBeNull();
    expect(container.querySelector("#clip-tags")).not.toBeNull();
    expect(container.querySelector("#clip-mode")).not.toBeNull();
    expect(container.querySelector('[data-testid="clip-body-tabs"]')).not.toBeNull();
    expect(usePopupStore.getState().showAdvanced).toBe(true);
  });

  test("AI enrich is truly disabled with an inline hint until a gateway is configured", () => {
    const container = renderForm();

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="clip-details-toggle"]')!.click();
    });

    const aiButton = container.querySelector<HTMLButtonElement>("#clip-ai-enrich-btn");
    expect(aiButton?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="clip-ai-not-configured-hint"]')).not.toBeNull();

    act(() => {
      setAiProvider({ enabled: true, model: "gpt-test", apiKey: "sk-test" });
    });

    expect(container.querySelector<HTMLButtonElement>("#clip-ai-enrich-btn")?.disabled).toBe(false);
    expect(container.querySelector('[data-testid="clip-ai-not-configured-hint"]')).toBeNull();
  });

  test("shows inline personal note on primary card, defaults existing URL to update-meta, and gates body overwrite behind diff compare", () => {
    const actions: string[] = [];
    env = installDomEnv();
    root = createRoot(env.container);
    usePopupStore.setState({
      existingLookup: {
        found: true,
        normalizedUrl: SAMPLE_ARTICLE.url,
        document: {
          id: asDocumentId("doc_existing_1"),
          workspaceId: asWorkspaceId("ws_popup"),
          spaceId: SAMPLE_SPACE.id,
          visibility: "user",
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          kind: "clip",
          title: "Saved Article Title",
          icon: null,
          docStatus: null,
          slug: "saved-article-title",
          dailyDate: null,
          contentMarkdown: "Old saved body",
          contentText: "Old saved body",
          excerpt: "Old saved body",
          tags: ["saved"],
          sourceUrl: SAMPLE_ARTICLE.url,
          sourceMeta: {},
          properties: null,
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          trashGeneration: null,
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        },
        comments: [],
        threadBindings: [],
      },
    });
    act(() => {
      root?.render(
        <PopupClipForm
          isConfigured
          draftRestored={false}
          tagsInputRef={{ current: null }}
          pendingReplaceKind="template"
          onKeepEdits={() => actions.push("keep")}
          onConfirmReplace={() => actions.push("replace")}
          onMarkEdited={() => undefined}
          onTriggerTabUi={() => undefined}
          onSelectTemplate={() => undefined}
          onRunAiEnrich={() => undefined}
          onClipPage={(action) => actions.push(action)}
        />,
      );
    });

    // Quick personal note sits on the initial card before expanding details.
    expect(env.container.querySelector("#clip-personal-note")).not.toBeNull();
    // Conflict bar guards dirty edits when switching templates.
    expect(env.container.querySelector('[data-testid="popup-replace-conflict-bar"]')).not.toBeNull();

    // Default submit for existing URL is update-meta, NOT silent body overwrite.
    const defaultBtn = env.container.querySelector<HTMLButtonElement>("#clip-update-meta-submit")!;
    expect(defaultBtn).not.toBeNull();
    act(() => defaultBtn.click());
    expect(actions).toEqual(["update-meta"]);

    // Overwriting body requires clicking Compare & Overwrite, then confirming.
    const compareBtn = [...env.container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("对比并覆盖正文"),
    )!;
    act(() => compareBtn.click());
    expect(env.container.querySelector('[data-testid="popup-overwrite-compare"]')).not.toBeNull();

    const confirmBtn = env.container.querySelector<HTMLButtonElement>("#clip-update-submit")!;
    act(() => confirmBtn.click());
    expect(actions).toEqual(["update-meta", "update-body"]);
  });

  test("localizes built-in template display names and singular image counts in en-US", () => {
    initInkadeI18n("en-US");
    expect(localizeBuiltinTemplateName("通用网页文章", t)).toBe("General Web Article");
    expect(localizeBuiltinTemplateName("Custom Team Template", t)).toBe("Custom Team Template");

    const singleImgVm = derivePopupClipViewModel(
      {
        clipMode: "client-dom",
        extracted: { ...SAMPLE_ARTICLE, imageUrls: ["https://example.com/diagram.png"] },
        templates: BUILTIN_CLIPPER_TEMPLATES,
        selectedTemplateId: "tpl_default_article",
        autoMatchedTemplateId: "tpl_default_article",
        mirrorImages: true,
        saveSnapshot: true,
        appendToDaily: false,
      },
      t,
    );
    expect(singleImgVm.selectedTemplateLabel).toBe("General Web Article (auto-matched)");
    expect(singleImgVm.metaSummary).toContain("1 image");
    expect(singleImgVm.metaSummary).not.toContain("1 images");

    const multiImgVm = derivePopupClipViewModel(
      {
        clipMode: "client-dom",
        extracted: {
          ...SAMPLE_ARTICLE,
          imageUrls: ["https://example.com/a.png", "https://example.com/b.png"],
        },
        templates: BUILTIN_CLIPPER_TEMPLATES,
        selectedTemplateId: "tpl_default_article",
        autoMatchedTemplateId: "",
        mirrorImages: true,
        saveSnapshot: true,
        appendToDaily: false,
      },
      t,
    );
    expect(multiImgVm.metaSummary).toContain("2 images");

    const cjkVm = derivePopupClipViewModel(
      {
        clipMode: "client-dom",
        extracted: {
          ...SAMPLE_ARTICLE,
          markdown: "中文测试内容",
          meta: { ...SAMPLE_ARTICLE.meta, wordCount: 999 },
        },
        templates: BUILTIN_CLIPPER_TEMPLATES,
        selectedTemplateId: "tpl_default_article",
        autoMatchedTemplateId: "",
        mirrorImages: false,
        saveSnapshot: false,
        appendToDaily: false,
      },
      t,
    );
    expect(cjkVm.metaSummary).toContain("6 words");
    expect(cjkVm.metaSummary).toContain("1 min");

    const emptyMarkdownVm = derivePopupClipViewModel(
      {
        clipMode: "client-dom",
        extracted: {
          ...SAMPLE_ARTICLE,
          markdown: "",
          meta: { ...SAMPLE_ARTICLE.meta, wordCount: 520 },
        },
        templates: BUILTIN_CLIPPER_TEMPLATES,
        selectedTemplateId: "tpl_default_article",
        autoMatchedTemplateId: "",
        mirrorImages: false,
        saveSnapshot: false,
        appendToDaily: false,
      },
      t,
    );
    expect(emptyMarkdownVm.metaSummary).toContain("520 words");
    expect(emptyMarkdownVm.metaSummary).toContain("2 min");
  });
});
