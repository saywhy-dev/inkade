import {
  extractToc,
  MOBILE_ACCENT_PRESETS,
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  MOBILE_UI_SKIN_IDS,
  parseMobileHostMessage,
  postMobileCanvasBridgeMessage,
  registerMobileCanvasMessageSink,
  stripLeadingDuplicateTitle,
  stripMarkdownSpeakerNotes,
  type DocumentKind,
  type MobileCanvasHighlightSummary,
  type MobileCanvasMode,
  type MobileCanvasOutlineNodeSummary,
  type MobileCanvasThemePayload,
  type MobileCanvasThreadBindingSummary,
  type MobileCanvasToHostMessageInput,
  type MobileCanvasMessageSink,
  type MobileCanvasTocHeading,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import { DEFAULT_INKADE_SKIN_ID, isInkadeSkinId, type InkadeSkinId } from "@inkade/ui/primitives";
import { applyUiAppearanceToDocument } from "@inkade/ui/appearance";

export const MOBILE_PRELOAD_DOC_ID = "__preload__" as const;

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

export type MobileCanvasBridgeSink = MobileCanvasMessageSink;

declare global {
  interface Window {
    __INKADE_MOBILE_CANVAS_RECEIVE__?: (raw: unknown, sessionToken?: string) => boolean;
    ReactNativeWebView?: {
      postMessage?: (data: string) => void;
    };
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
  return postMobileCanvasBridgeMessage(message, sink ?? resolveMobileCanvasNativeSink());
}

/**
 * Resolves the platform transport for canvas-to-host messages: the native WebView bridge when the
 * canvas runs inside the RN host shell, otherwise `null` for desktop/web rendering.
 */
export function resolveMobileCanvasNativeSink(): MobileCanvasMessageSink | null {
  if (typeof window === "undefined") return null;
  const rnWebView = window.ReactNativeWebView;
  if (typeof rnWebView?.postMessage !== "function") return null;
  return {
    postMessage: (payload: string): void => {
      rnWebView.postMessage?.(payload);
    },
  };
}

/**
 * Installs the resolved native transport as the process-wide canvas message sink so editor blocks
 * (e.g. `InkadeViewBlock`) share one trusted channel with the canvas HUD hooks.
 */
export function registerMobileCanvasNativeSink(): () => void {
  const sink = resolveMobileCanvasNativeSink();
  registerMobileCanvasMessageSink(sink);
  return () => registerMobileCanvasMessageSink(null);
}

export interface MobileCanvasBridgeRegistrationOptions {
  readonly sessionToken?: string | null | undefined;
  readonly sink?: MobileCanvasBridgeSink | null | undefined;
}

/**
 * Reads the per-WebView Bridge v2 session token that the native host appends to the canvas URL.
 */
export function resolveMobileBridgeSessionToken(search?: string | null): string | null {
  if (!search) return null;
  const token = new URLSearchParams(search).get(MOBILE_BRIDGE_SESSION_TOKEN_PARAM)?.trim();
  return token ? token : null;
}

export function registerMobileCanvasBridge(
  onMessage: (message: MobileHostToCanvasMessage) => void,
  targets?: {
    readonly win?: Window | null | undefined;
    readonly doc?: Document | null | undefined;
  },
  options?: MobileCanvasBridgeRegistrationOptions,
): () => void {
  const win = targets && "win" in targets ? targets.win : typeof window !== "undefined" ? window : null;
  const doc =
    targets && "doc" in targets ? targets.doc : typeof document !== "undefined" ? document : null;
  const sessionToken =
    options?.sessionToken?.trim() ||
    (win ? resolveMobileBridgeSessionToken(win.location.search) : null);

  const dispatchRaw = (raw: unknown, providedToken?: string | null): boolean => {
    const envelope = unwrapBridgeSessionEnvelope(raw);
    if (sessionToken && (providedToken ?? envelope.token) !== sessionToken) return false;
    const parsed = parseMobileHostMessage(envelope.payload);
    if (!parsed) return false;
    try {
      onMessage(parsed);
    } catch (error) {
      if (parsed.kind === "flush_now" && parsed.requestId) {
        postMobileCanvasMessage(
          {
            kind: "flush_ack",
            requestId: parsed.requestId,
            ok: false,
            error: error instanceof Error ? error.message.slice(0, 2000) : "flush failed",
            protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
          },
          options?.sink,
        );
      }
      return false;
    }
    if (parsed.kind === "flush_now" && parsed.requestId) {
      postMobileCanvasMessage(
        {
          kind: "flush_ack",
          requestId: parsed.requestId,
          ok: true,
          protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        },
        options?.sink,
      );
    }
    return true;
  };

  const receive = (raw: unknown, providedToken?: string): boolean =>
    dispatchRaw(raw, providedToken);

  const handleMessageEvent = (event: Event): void => {
    const messageEvent = event as MessageEvent<unknown>;
    if (!win || !isTrustedCanvasMessageEvent(win, messageEvent)) return;
    dispatchRaw(messageEvent.data);
  };

  if (win) {
    win.addEventListener("message", handleMessageEvent);
    win.__INKADE_MOBILE_CANVAS_RECEIVE__ = receive;
  }
  if (doc) {
    doc.addEventListener("message", handleMessageEvent);
  }

  return () => {
    if (win) {
      win.removeEventListener("message", handleMessageEvent);
      if (win.__INKADE_MOBILE_CANVAS_RECEIVE__ === receive) {
        delete win.__INKADE_MOBILE_CANVAS_RECEIVE__;
      }
    }
    if (doc) {
      doc.removeEventListener("message", handleMessageEvent);
    }
  };
}

function hasNativeBridgeHost(win: Window): boolean {
  return typeof win.ReactNativeWebView?.postMessage === "function";
}

function isOfflineWebViewLocation(win: Window): boolean {
  const protocol = win.location?.protocol;
  return protocol === "file:" || protocol === "inkade-app:";
}

function isTrustedCanvasMessageEvent(win: Window, event: MessageEvent<unknown>): boolean {
  const sameOrigin = event.origin === win.location.origin;
  if (sameOrigin && (event.source === win || event.source === null)) return true;
  // Offline bundled shells use an opaque origin; only accept them when the native bridge exists.
  return (
    event.origin === "null" &&
    (event.source === win || event.source === null) &&
    hasNativeBridgeHost(win) &&
    isOfflineWebViewLocation(win)
  );
}

function unwrapBridgeSessionEnvelope(raw: unknown): { payload: unknown; token: string | null } {
  let candidate = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) return { payload: raw, token: null };
      throw error;
    }
  }
  if (candidate && typeof candidate === "object" && MOBILE_BRIDGE_SESSION_TOKEN_FIELD in candidate) {
    const envelope = candidate as Record<string, unknown>;
    const token = envelope[MOBILE_BRIDGE_SESSION_TOKEN_FIELD];
    return {
      payload: envelope.message,
      token: typeof token === "string" && token.length > 0 ? token : null,
    };
  }
  return { payload: candidate, token: null };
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
