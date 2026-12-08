import {
  extractToc,
  MOBILE_ACCENT_PRESETS,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  MOBILE_UI_SKIN_IDS,
  parseMobileHostMessage,
  stripLeadingDuplicateTitle,
  stripMarkdownSpeakerNotes,
  type DocumentKind,
  type MobileCanvasHighlightSummary,
  type MobileCanvasMode,
  type MobileCanvasOutlineNodeSummary,
  type MobileCanvasThemePayload,
  type MobileCanvasThreadBindingSummary,
  type MobileCanvasToHostMessageInput,
  type MobileCanvasTocHeading,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import { DEFAULT_INKADE_SKIN_ID, isInkadeSkinId, type InkadeSkinId } from "@inkade/ui";
import { applyUiAppearanceToDocument } from "@inkade/ui/appearance";

export const MOBILE_PRELOAD_DOC_ID = "__preload__" as const;
export const SCROLL_DIRECTION_THRESHOLD_PX = 12;

export const DEFAULT_MOBILE_CANVAS_THEME: MobileCanvasThemePayload = {
  surface: "light",
  accent: "indigo",
  paperMode: "default",
  readerFont: "sans",
  fontSize: "base",
  typeset: "standard",
  motionProfile: "comfort",
  uiSkinId: DEFAULT_INKADE_SKIN_ID,
  fontScale: 1,
};

export interface MobileCanvasDocumentState {
  readonly documentId: string;
  readonly title: string;
  readonly documentKind: DocumentKind;
  readonly markdown: string;
  readonly version: number;
  readonly sourceUrl: string | null;
  readonly mode: MobileCanvasMode;
  readonly bindings: readonly MobileCanvasThreadBindingSummary[];
  readonly highlights: readonly MobileCanvasHighlightSummary[];
  readonly outlineNodes: readonly MobileCanvasOutlineNodeSummary[] | undefined;
  readonly hasReceivedDocument: boolean;
}

export interface MobileCanvasBridgeSink {
  readonly postMessage: (payload: string) => void;
}

declare global {
  interface Window {
    __INKADE_MOBILE_CANVAS_RECEIVE__?: (raw: unknown) => boolean;
  }
}

export function isPreloadDocId(docId: string | undefined): boolean {
  return !docId || docId === MOBILE_PRELOAD_DOC_ID || docId === "preload";
}

/**
 * Applies or clears `inputmode="none"` on all ProseMirror editors inside the mobile canvas
 * and toggles `data-ime-suppressed` on the canvas root so soft keyboards (e.g. Android Gboard)
 * stay suppressed while native overlays like the Aa Format Matrix are open.
 */
export function syncProseMirrorImeSuppression(
  container: HTMLElement | null,
  suppressed: boolean,
): void {
  if (!container) return;
  if (suppressed) {
    container.dataset.imeSuppressed = "true";
  } else {
    delete container.dataset.imeSuppressed;
  }
  const pmNodes = container.querySelectorAll<HTMLElement>(".ProseMirror");
  for (const pm of pmNodes) {
    if (suppressed) {
      pm.setAttribute("inputmode", "none");
    } else {
      pm.removeAttribute("inputmode");
    }
  }
}

export function createInitialCanvasDocumentState(
  initialDocId: string,
): MobileCanvasDocumentState {
  return {
    documentId: isPreloadDocId(initialDocId) ? MOBILE_PRELOAD_DOC_ID : initialDocId,
    title: "",
    documentKind: "article",
    markdown: "",
    version: 1,
    sourceUrl: null,
    mode: "read",
    bindings: [],
    highlights: [],
    outlineNodes: undefined,
    hasReceivedDocument: false,
  };
}

export function postMobileCanvasMessage(
  message: MobileCanvasToHostMessageInput,
  sink?: MobileCanvasBridgeSink | null,
): boolean {
  const serialized = JSON.stringify(message);
  if (sink) {
    try {
      sink.postMessage(serialized);
      return true;
    } catch {
      /* Bridge sink failure should not throw inside UI event handlers. */
      return false;
    }
  }
  if (typeof window === "undefined") return false;
  const rnWebView = window.ReactNativeWebView;
  if (typeof rnWebView?.postMessage !== "function") return false;
  try {
    rnWebView.postMessage(serialized);
    return true;
  } catch {
    /* WebView host teardown may drop messages during navigation. */
    return false;
  }
}

export function registerMobileCanvasBridge(
  onMessage: (message: MobileHostToCanvasMessage) => void,
  targets?: {
    readonly win?: Window | null | undefined;
    readonly doc?: Document | null | undefined;
  },
): () => void {
  const win = targets && "win" in targets ? targets.win : typeof window !== "undefined" ? window : null;
  const doc =
    targets && "doc" in targets ? targets.doc : typeof document !== "undefined" ? document : null;

  const dispatchRaw = (raw: unknown): boolean => {
    const parsed = parseMobileHostMessage(raw);
    if (!parsed) return false;
    onMessage(parsed);
    return true;
  };

  const handleMessageEvent = (event: Event): void => {
    const messageEvent = event as MessageEvent<unknown>;
    dispatchRaw(messageEvent.data);
  };

  if (win) {
    win.addEventListener("message", handleMessageEvent);
    win.__INKADE_MOBILE_CANVAS_RECEIVE__ = dispatchRaw;
  }
  if (doc) {
    doc.addEventListener("message", handleMessageEvent);
  }

  return () => {
    if (win) {
      win.removeEventListener("message", handleMessageEvent);
      if (win.__INKADE_MOBILE_CANVAS_RECEIVE__ === dispatchRaw) {
        delete win.__INKADE_MOBILE_CANVAS_RECEIVE__;
      }
    }
    if (doc) {
      doc.removeEventListener("message", handleMessageEvent);
    }
  };
}

export function resolveMobileCanvasSkinId(theme: MobileCanvasThemePayload): InkadeSkinId {
  if (theme.uiSkinId && isInkadeSkinId(theme.uiSkinId)) {
    return theme.uiSkinId;
  }
  return DEFAULT_INKADE_SKIN_ID;
}

export function clampMobileFontScale(fontScale: number | undefined): number {
  if (typeof fontScale !== "number" || !Number.isFinite(fontScale)) return 1;
  return Math.min(1.6, Math.max(0.8, fontScale));
}

export function applyMobileCanvasTheme(
  theme: MobileCanvasThemePayload,
  options?: {
    readonly root?: HTMLElement | undefined;
    readonly freezeTransitions?: boolean | undefined;
  },
): "light" | "dark" {
  const isDarkSurface = theme.surface === "dark" || theme.surface === "dark-dimmed";
  const effectiveTheme = applyUiAppearanceToDocument(
    {
      themePreference: isDarkSurface ? "dark" : "light",
      surfaceTheme: theme.surface,
      accentPreset: theme.accent,
      typesetPreset: theme.typeset ?? "standard",
      motionProfile: theme.motionProfile ?? "comfort",
      readerPaper: theme.paperMode,
      readerFontFamily: theme.readerFont,
      readerMeasure: "full",
    },
    options,
  );

  const root = options?.root ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (root) {
    const scale = clampMobileFontScale(theme.fontScale);
    if (root.dataset) {
      root.dataset.mobileEditor = "true";
      root.dataset.mobileFontSize = theme.fontSize;
      root.dataset.mobileSkin = resolveMobileCanvasSkinId(theme);
    }
    root.style?.setProperty?.("--inkade-mobile-font-scale", String(scale));
  }

  return effectiveTheme;
}

function parseQueryEnum<T extends string>(
  raw: string | null,
  allowed: readonly T[],
): T | undefined {
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

/**
 * Optional zero-flash URL theme hydration when RN appends theme hints on initial preload URL.
 */
export function parseInitialThemeFromSearch(
  search: string | undefined,
): MobileCanvasThemePayload {
  if (!search) return DEFAULT_MOBILE_CANVAS_THEME;
  const params = new URLSearchParams(search);
  const surface = parseQueryEnum(params.get("surface"), MOBILE_SURFACE_THEMES);
  const accent = parseQueryEnum(params.get("accent"), MOBILE_ACCENT_PRESETS);
  const paperMode = parseQueryEnum(params.get("paper"), MOBILE_PAPER_MODES);
  const readerFont = parseQueryEnum(params.get("font"), MOBILE_READER_FONTS);
  const fontSize = parseQueryEnum(params.get("size"), MOBILE_READER_FONT_SIZES);
  const typeset = parseQueryEnum(params.get("typeset"), MOBILE_TYPESET_PRESETS);
  const motionProfile = parseQueryEnum(params.get("motion"), MOBILE_MOTION_PROFILES);
  const uiSkinId = parseQueryEnum(params.get("skin"), MOBILE_UI_SKIN_IDS);
  const rawScale = params.get("scale");
  const parsedScale = rawScale !== null ? Number(rawScale) : undefined;

  return {
    surface: surface ?? DEFAULT_MOBILE_CANVAS_THEME.surface,
    accent: accent ?? DEFAULT_MOBILE_CANVAS_THEME.accent,
    paperMode: paperMode ?? DEFAULT_MOBILE_CANVAS_THEME.paperMode,
    readerFont: readerFont ?? DEFAULT_MOBILE_CANVAS_THEME.readerFont,
    fontSize: fontSize ?? DEFAULT_MOBILE_CANVAS_THEME.fontSize,
    typeset: typeset ?? DEFAULT_MOBILE_CANVAS_THEME.typeset,
    motionProfile: motionProfile ?? DEFAULT_MOBILE_CANVAS_THEME.motionProfile,
    uiSkinId: uiSkinId ?? DEFAULT_MOBILE_CANVAS_THEME.uiSkinId,
    fontScale:
      parsedScale !== undefined && Number.isFinite(parsedScale)
        ? clampMobileFontScale(parsedScale)
        : DEFAULT_MOBILE_CANVAS_THEME.fontScale,
  };
}

/**
 * Extracts deterministic TOC headings aligned with `ArticleReader`'s `rehype-slug` IDs.
 */
export function extractTocHeadings(
  markdown: string,
  title?: string,
): readonly MobileCanvasTocHeading[] {
  const withoutNotes = stripMarkdownSpeakerNotes(markdown);
  const normalized = title ? stripLeadingDuplicateTitle(withoutNotes, title) : withoutNotes;
  return extractToc(normalized)
    .filter((entry) => entry.slug.length > 0)
    .map((entry) => ({
      id: entry.slug,
      level: Math.min(6, Math.max(1, entry.depth)),
      text: entry.text,
    }));
}

export interface ScrollDirectionSample {
  readonly direction: "up" | "down" | null;
  readonly scrollY: number;
  readonly progress: number;
}

export interface ScrollDirectionTracker {
  readonly update: (scrollY: number, maxScroll: number) => ScrollDirectionSample;
  readonly reset: (initialY?: number) => void;
}

/**
 * Hysteresis scroll tracker suppressing jitter below `thresholdPx` (default 12px)
 * so RN read-mode chrome only auto-hides/shows on deliberate scrolling.
 */
export function createScrollDirectionTracker(
  thresholdPx = SCROLL_DIRECTION_THRESHOLD_PX,
): ScrollDirectionTracker {
  const minDelta = Math.max(1, thresholdPx);
  let anchorY = 0;
  let lastEmittedDirection: "up" | "down" | null = null;

  return {
    update(rawScrollY: number, rawMaxScroll: number): ScrollDirectionSample {
      const scrollY = Math.max(0, Number.isFinite(rawScrollY) ? rawScrollY : 0);
      const maxScroll = Math.max(0, Number.isFinite(rawMaxScroll) ? rawMaxScroll : 0);
      const progress = maxScroll <= 0 ? 0 : Math.min(1, Math.max(0, scrollY / maxScroll));

      if (scrollY <= 4) {
        anchorY = scrollY;
        if (lastEmittedDirection === "down") {
          lastEmittedDirection = "up";
          return { direction: "up", scrollY, progress };
        }
        return { direction: null, scrollY, progress };
      }

      const delta = scrollY - anchorY;
      if (Math.abs(delta) < minDelta) {
        return { direction: null, scrollY, progress };
      }

      const nextDirection: "up" | "down" = delta > 0 ? "down" : "up";
      anchorY = scrollY;
      if (nextDirection === lastEmittedDirection) {
        return { direction: null, scrollY, progress };
      }
      lastEmittedDirection = nextDirection;
      return { direction: nextDirection, scrollY, progress };
    },

    reset(initialY = 0): void {
      anchorY = Math.max(0, Number.isFinite(initialY) ? initialY : 0);
      lastEmittedDirection = null;
    },
  };
}

export interface DirtySaveGuard {
  readonly isDirty: () => boolean;
  readonly syncClean: (documentId: string, version: number, markdown: string) => void;
  readonly markDirty: () => void;
  readonly recordDraft: (markdown: string) => void;
  readonly flushIfDirty: (
    readLatestMarkdown: () => string,
    hasEditorPendingChanges?: boolean,
  ) => { readonly documentId: string; readonly markdown: string; readonly expectedVersion: number } | null;
}

/**
 * Guards article saves against spurious ProseMirror trailing-newline diffs on unedited documents
 * while ensuring dirty edits always flush synchronously on `flush_now` / `pagehide`.
 */
export function createDirtySaveGuard(): DirtySaveGuard {
  let dirty = false;
  let documentId = "";
  let version = 1;
  let latestMarkdown = "";

  return {
    isDirty: () => dirty,
    syncClean(nextDocId: string, nextVersion: number, nextMarkdown: string): void {
      documentId = nextDocId;
      version = Math.max(1, nextVersion);
      latestMarkdown = nextMarkdown;
      dirty = false;
    },
    markDirty(): void {
      dirty = true;
    },
    recordDraft(nextMarkdown: string): void {
      latestMarkdown = nextMarkdown;
      dirty = true;
    },
    flushIfDirty(readLatestMarkdown, hasEditorPendingChanges = false) {
      if (!documentId || isPreloadDocId(documentId)) return null;
      if (!dirty && !hasEditorPendingChanges) return null;
      const flushed = readLatestMarkdown();
      latestMarkdown = flushed;
      dirty = false;
      return {
        documentId,
        markdown: latestMarkdown,
        expectedVersion: version,
      };
    },
  };
}
