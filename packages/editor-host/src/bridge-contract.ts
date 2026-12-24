import type {
  EffectiveTheme,
  MobileBridgeAuthMismatchReason,
  MobileCanvasCommentSummary,
  MobileCanvasMessageSink,
  MobileCanvasMode,
  MobileCanvasOutlineNodeSummary,
  MobileCanvasThemePayload,
  MobileCanvasThreadBindingSummary,
  MobileCanvasTocHeading,
  MobileCanvasToHostMessageInput,
  MobileHostToCanvasMessage,
} from "@inkade/core/pure";
import {
  DOCUMENT_KINDS,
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
  parseMobileHostMessage,
  postMobileCanvasBridgeMessage,
  registerMobileCanvasMessageSink,
  stripLeadingDuplicateTitle,
  MOBILE_CANVAS_MODES,
} from "@inkade/core/pure";
import { extractToc, stripMarkdownSpeakerNotes } from "@inkade/core/editor-lite";
import type { DocumentKind } from "@inkade/core";
import { applyUiAppearanceToDocument } from "@inkade/ui/appearance";

export const MOBILE_PRELOAD_DOC_ID = "__preload__" as const;
export const MOBILE_KEYBOARD_INSET_CSS_VAR = "--inkade-mobile-keyboard-inset" as const;

export const DEFAULT_MOBILE_CANVAS_THEME: MobileCanvasThemePayload = {
  surface: MOBILE_SURFACE_THEMES.byKey.Light,
  accent: MOBILE_ACCENT_PRESETS.byKey.Indigo,
  paperMode: MOBILE_PAPER_MODES.byKey.Default,
  readerFont: MOBILE_READER_FONTS.byKey.Sans,
  fontSize: MOBILE_READER_FONT_SIZES.byKey.Base,
  typeset: MOBILE_TYPESET_PRESETS.byKey.Standard,
  motionProfile: MOBILE_MOTION_PROFILES.byKey.Comfort,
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
  readonly comments: readonly MobileCanvasCommentSummary[];
  readonly outlineNodes: readonly MobileCanvasOutlineNodeSummary[] | undefined;
  readonly hasReceivedDocument: boolean;
}

export type MobileCanvasBridgeSink = MobileCanvasMessageSink;

let activeBridgeSessionToken: string | null = null;
let bridgeMountGenerationSeq = 0;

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

/** Shared clean-body normalization for bridge dispatch and math hydration gating. */
export function resolveMobileCanvasCleanBody(
  documentKind: DocumentKind,
  markdown: string,
  title: string,
): string {
  return documentKind === DOCUMENT_KINDS.byKey.Outline ? markdown : stripLeadingDuplicateTitle(markdown, title);
}

export function createInitialCanvasDocumentState(
  initialDocId: string,
): MobileCanvasDocumentState {
  return {
    documentId: isPreloadDocId(initialDocId) ? MOBILE_PRELOAD_DOC_ID : initialDocId,
    title: "",
    documentKind: DOCUMENT_KINDS.byKey.Article,
    markdown: "",
    version: 1,
    sourceUrl: null,
    mode: MOBILE_CANVAS_MODES.byKey.Read,
    bindings: [],
    comments: [],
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

/** Emits the authenticated Bridge v2 request that lets read-mode body taps enter edit mode. */
export function postMobileCanvasRequestEditMode(
  documentId: string,
  sink?: MobileCanvasBridgeSink | null,
): boolean {
  return postMobileCanvasMessage({ kind: "request_edit_mode", documentId }, sink);
}

/**
 * Resolves the platform transport for canvas-to-host messages: the native WebView bridge when the
 * canvas runs inside the RN host shell, otherwise `null` for desktop/web rendering.
 */
function resolveMobileCanvasNativeSink(): MobileCanvasMessageSink | null {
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

/**
 * Posts a structured runtime crash event to the native host over the same bridge channel that
 * carries canvas messages. `runtime_error` is a first-class Bridge v2 canvas-to-host message, and
 * includes the per-session token when present for host-side correlation.
 */
export function reportMobileCanvasRuntimeError(params: {
  readonly documentId: string;
  readonly error: unknown;
  readonly componentStack?: string | undefined;
}): boolean {
  const rawMessage =
    params.error instanceof Error
      ? `${params.error.name || "Error"}: ${params.error.message}`
      : String(params.error);
  const errorText = rawMessage.slice(0, 1800);
  const sessionToken =
    activeBridgeSessionToken ??
    (typeof window !== "undefined"
      ? resolveMobileBridgeSessionToken(window.location.search)
      : null);
  const payload: MobileCanvasToHostMessageInput = {
    kind: "runtime_error",
    documentId: params.documentId,
    error: errorText,
    protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
    ...(sessionToken ? { sessionToken } : {}),
    ...(params.componentStack ? { componentStack: params.componentStack.slice(0, 1000) } : {}),
  };
  return postMobileCanvasMessage(payload);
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
  if (token) return token;
  return null;
}

const KNOWN_MOBILE_HOST_MESSAGE_KIND_MAP: Readonly<Record<MobileHostToCanvasMessage["kind"], true>> = {
  hello: true,
  init: true,
  theme_change: true,
  document_update: true,
  set_mode: true,
  apply_rewrite: true,
  set_pdf_study_view: true,
  set_ime_suppressed: true,
  set_keyboard_inset: true,
  clear_selection: true,
  exec_command: true,
  insert_at_trigger: true,
  scroll_to_heading: true,
  flush_now: true,
  find_set_query: true,
  find_step: true,
  find_close: true,
  rotate_session_token: true,
};

/**
 * Zero-Zod pre-auth kind probe used solely to decide whether a trusted-origin unauthenticated
 * event warrants a payload-free `bridge_auth_mismatch` signal.
 */
function hasKnownMobileHostMessageKind(raw: unknown): boolean {
  let candidate = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) return false;
      throw error;
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return false;
  }
  const kind = (candidate as Record<string, unknown>).kind;
  return (
    typeof kind === "string" &&
    Object.prototype.hasOwnProperty.call(KNOWN_MOBILE_HOST_MESSAGE_KIND_MAP, kind)
  );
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
  let activeSessionToken =
    options?.sessionToken?.trim() ||
    (win ? resolveMobileBridgeSessionToken(win.location.search) : null);
  const previousRuntimeToken = activeBridgeSessionToken;
  activeBridgeSessionToken = activeSessionToken;

  let active = true;
  let authMismatchEmitted = false;
  bridgeMountGenerationSeq += 1;
  const mountGeneration = bridgeMountGenerationSeq;
  let sessionGeneration = 0;
  const resolvedSink = (): MobileCanvasBridgeSink | null =>
    resolveSinkForWindow(win, options?.sink);
  const isCurrentGeneration = (expectedSessionGen: number): boolean =>
    active &&
    mountGeneration === bridgeMountGenerationSeq &&
    sessionGeneration === expectedSessionGen;
  const emitAuthMismatchOnce = (reason: MobileBridgeAuthMismatchReason): void => {
    if (authMismatchEmitted) return;
    authMismatchEmitted = true;
    postMobileCanvasMessage(
      {
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason,
      },
      resolvedSink(),
    );
  };
  const dispatchRaw = (
    raw: unknown,
    providedToken?: string | null,
    fromTrustedMessageEvent = false,
  ): boolean => {
    // A stale mount (unmounted/reloaded WebView) must ignore late host messages and acks.
    if (!active || mountGeneration !== bridgeMountGenerationSeq) return false;
    const envelope = unwrapBridgeSessionEnvelope(raw);
    const shouldSignalAuthMismatch =
      fromTrustedMessageEvent &&
      (envelope.hasTokenEnvelope || hasKnownMobileHostMessageKind(envelope.payload));
    // Fail closed: a canvas without a mounted per-WebView session token rejects every message,
    // regardless of host UA, ReactNativeWebView presence, or webdriver flags.
    if (!activeSessionToken) {
      if (shouldSignalAuthMismatch) emitAuthMismatchOnce("missing_session_token");
      return false;
    }
    const candidateToken = providedToken ?? envelope.token;
    if (candidateToken !== activeSessionToken) {
      if (shouldSignalAuthMismatch) {
        emitAuthMismatchOnce(
          candidateToken === null ? "missing_session_token" : "token_mismatch",
        );
      }
      return false;
    }
    const parsed = parseMobileHostMessage(envelope.payload);
    if (!parsed) return false;
    const preDispatchSessionGen = sessionGeneration;
    if (parsed.kind === "rotate_session_token") {
      try {
        onMessage(parsed);
      } catch (error) {
        if (parsed.requestId && isCurrentGeneration(preDispatchSessionGen)) {
          postMobileCanvasMessage(
            {
              kind: "session_token_rotated",
              requestId: parsed.requestId,
              ok: false,
              error: error instanceof Error ? error.message.slice(0, 2000) : "token rotation failed",
              protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
            },
            resolvedSink(),
          );
        }
        return false;
      }
      if (!isCurrentGeneration(preDispatchSessionGen)) return false;
      sessionGeneration += 1;
      activeSessionToken = parsed.sessionToken;
      activeBridgeSessionToken = parsed.sessionToken;
      if (parsed.requestId) {
        postMobileCanvasMessage(
          {
            kind: "session_token_rotated",
            requestId: parsed.requestId,
            ok: true,
            protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
          },
          resolvedSink(),
        );
      }
      return true;
    }
    try {
      onMessage(parsed);
    } catch (error) {
      if (parsed.kind === "flush_now" && parsed.requestId && isCurrentGeneration(preDispatchSessionGen)) {
        postMobileCanvasMessage(
          {
            kind: "flush_ack",
            requestId: parsed.requestId,
            ok: false,
            error: error instanceof Error ? error.message.slice(0, 2000) : "flush failed",
            protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
          },
          resolvedSink(),
        );
      }
      return false;
    }
    if (parsed.kind === "flush_now" && parsed.requestId && isCurrentGeneration(preDispatchSessionGen)) {
      postMobileCanvasMessage(
        {
          kind: "flush_ack",
          requestId: parsed.requestId,
          ok: true,
          protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        },
        resolvedSink(),
      );
    }
    return true;
  };

  const receive = (raw: unknown, providedToken?: string): boolean =>
    dispatchRaw(raw, providedToken, false);

  const handleMessageEvent = (event: Event): void => {
    const messageEvent = event as MessageEvent<unknown>;
    if (!win || !isTrustedCanvasMessageEvent(win, messageEvent)) return;
    dispatchRaw(messageEvent.data, undefined, true);
  };

  if (win) {
    win.addEventListener("message", handleMessageEvent);
    win.__INKADE_MOBILE_CANVAS_RECEIVE__ = receive;
  }
  if (doc) {
    doc.addEventListener("message", handleMessageEvent);
  }

  return () => {
    active = false;
    if (activeBridgeSessionToken === activeSessionToken) {
      activeBridgeSessionToken = previousRuntimeToken;
    }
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

function isOfflineNativeWebViewLocation(win: Window): boolean {
  const location = win.location;
  if (!location) return false;
  if (location.protocol === "file:") return true;
  if (
    location.protocol === "inkade-app:" &&
    (location.hostname === "localhost" || location.origin === "inkade-app://localhost")
  ) {
    return true;
  }
  return location.origin === "https://appassets.androidplatform.net";
}

/**
 * Binds every canvas message to the exact `win.location` origin (scheme + host + port) and an
 * expected source. Opaque origins (`"null"` / `""`) are accepted ONLY for offline native WebView
 * shells (`file:`, `inkade-app://localhost`, Android `https://appassets.androidplatform.net`)
 * carrying the native bridge; browser pages can never spoof an opaque origin.
 */
export function isTrustedCanvasMessageEvent(
  win: Window,
  event: MessageEvent<unknown>,
): boolean {
  const sourceTrusted = event.source === win || event.source === null;
  if (!sourceTrusted) return false;
  const expectedOrigin = win.location.origin;
  if (expectedOrigin && event.origin === expectedOrigin && event.origin !== "null") {
    return true;
  }
  if (!isOfflineNativeWebViewLocation(win) || !hasNativeBridgeHost(win)) return false;
  return event.origin === "null" || event.origin === "";
}

function resolveSinkForWindow(
  win: Window | null | undefined,
  explicitSink: MobileCanvasBridgeSink | null | undefined,
): MobileCanvasBridgeSink | null {
  if (explicitSink !== undefined) return explicitSink;
  if (!win) return null;
  const rnWebView = win.ReactNativeWebView;
  if (typeof rnWebView?.postMessage !== "function") return null;
  return {
    postMessage: (payload: string): void => {
      rnWebView.postMessage?.(payload);
    },
  };
}

function unwrapBridgeSessionEnvelope(raw: unknown): {
  payload: unknown;
  token: string | null;
  hasTokenEnvelope: boolean;
} {
  let candidate = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) {
        return { payload: raw, token: null, hasTokenEnvelope: false };
      }
      throw error;
    }
  }
  if (
    candidate &&
    typeof candidate === "object" &&
    !Array.isArray(candidate) &&
    MOBILE_BRIDGE_SESSION_TOKEN_FIELD in candidate
  ) {
    const envelope = candidate as Record<string, unknown>;
    const token = envelope[MOBILE_BRIDGE_SESSION_TOKEN_FIELD];
    return {
      payload: envelope.message,
      token: typeof token === "string" && token.length > 0 ? token : null,
      hasTokenEnvelope: true,
    };
  }
  return { payload: candidate, token: null, hasTokenEnvelope: false };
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
): EffectiveTheme {
  const isDarkSurface =
    theme.surface === MOBILE_SURFACE_THEMES.byKey.Dark ||
    theme.surface === MOBILE_SURFACE_THEMES.byKey.DarkDimmed;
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
  const surface = parseQueryEnum(params.get("surface"), MOBILE_SURFACE_THEMES.values);
  const accent = parseQueryEnum(params.get("accent"), MOBILE_ACCENT_PRESETS.values);
  const paperMode = parseQueryEnum(params.get("paper"), MOBILE_PAPER_MODES.values);
  const readerFont = parseQueryEnum(params.get("font"), MOBILE_READER_FONTS.values);
  const fontSize = parseQueryEnum(params.get("size"), MOBILE_READER_FONT_SIZES.values);
  const typeset = parseQueryEnum(params.get("typeset"), MOBILE_TYPESET_PRESETS.values);
  const motionProfile = parseQueryEnum(params.get("motion"), MOBILE_MOTION_PROFILES.values);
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

/**
 * The public trust-boundary contract consumed by both the Web host and the native WebView shells.
 * Every runtime envelope is validated by strict Zod schemas and requires the per-session token.
 */
export const EditorBridgeContract = {
  protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
  sessionTokenParam: MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  sessionTokenField: MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  parseMobileHostMessage,
  isTrustedCanvasMessageEvent,
  registerMobileCanvasBridge,
  resolveMobileBridgeSessionToken,
  postMobileCanvasMessage,
} as const;
