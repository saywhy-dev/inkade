import type { ParsedOutlineBatchOperation } from "@inkade/core";
import {
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  type MobileCanvasSelectionState,
  type MobileCanvasThemePayload,
  type MobileCanvasMode,
  type MobileCanvasToHostMessage,
  type MobileCanvasTocHeading,
  type MobileCanvasTrigger,
  type MobileHostToCanvasMessage,
  type MobilePdfStudyView,
  type MobileScrollAnchor,
  type MobileSelectionIntent,
} from "@inkade/core/pure";
import { parseMobileCanvasMessage } from "@inkade/core/mobile-bridge";
import type { MobileTheme } from "../theme/tokens.ts";

export const MOBILE_EDITOR_PRELOAD_DOC_ID = "preload" as const;

export interface MobileCanvasHostEventHandlers {
  readonly onReady?: ((documentId: string) => void) | undefined;
  readonly onSaveMarkdown?:
    | ((payload: {
        readonly documentId: string;
        readonly markdown: string;
        readonly expectedVersion: number;
      }) => void)
    | undefined;
  readonly onDraftSnapshot?:
    | ((payload: {
        readonly documentId: string;
        readonly markdown: string;
        readonly expectedVersion: number;
      }) => void)
    | undefined;
  readonly onSelectionState?: ((state: MobileCanvasSelectionState) => void) | undefined;
  readonly onTriggerOpen?: ((trigger: MobileCanvasTrigger) => void) | undefined;
  readonly onTriggerClose?: (() => void) | undefined;
  readonly onTocUpdated?:
    | ((payload: {
        readonly documentId: string;
        readonly headings: readonly MobileCanvasTocHeading[];
      }) => void)
    | undefined;
  readonly onScrollDirection?:
    | ((payload: { readonly direction: "up" | "down"; readonly scrollY: number }) => void)
    | undefined;
  readonly onScrollProgress?: ((progress: number) => void) | undefined;
  readonly onScrollAnchorUpdated?:
    | ((payload: {
        readonly documentId: string;
        readonly mode: MobileCanvasMode;
        readonly anchor: MobileScrollAnchor;
      }) => void)
    | undefined;
  readonly onRewriteApplied?:
    | ((payload: {
        readonly documentId: string;
        readonly requestId?: string | undefined;
        readonly applied: boolean;
        readonly markdown?: string | undefined;
        readonly error?: string | undefined;
      }) => void)
    | undefined;
  readonly onPdfStudyToggled?:
    | ((payload: {
        readonly activeView: MobilePdfStudyView;
        readonly page?: number | undefined;
      }) => void)
    | undefined;
  readonly onDirtyState?:
    | ((payload: { readonly documentId: string; readonly dirty: boolean }) => void)
    | undefined;
  readonly onNavigateWikilink?: ((target: string) => void) | undefined;
  readonly onOpenAdeBinding?:
    | ((payload: {
        readonly bindingId: string;
        readonly deepLink?: string | null | undefined;
      }) => void)
    | undefined;
  readonly onOpenMarginaliaSheet?:
    | ((payload: {
        readonly documentId: string;
        readonly commentId?: string | undefined;
      }) => void)
    | undefined;
  readonly onDispatchSelection?:
    | ((payload: {
        readonly documentId: string;
        readonly quote: string;
        readonly intent?: MobileSelectionIntent | undefined;
        readonly prefixContext?: string | undefined;
        readonly suffixContext?: string | undefined;
      }) => void)
    | undefined;
  readonly onReadSelectionChange?:
    | ((
        selection: Extract<MobileCanvasToHostMessage, { readonly kind: "read_selection_change" }>,
      ) => void)
    | undefined;
  readonly onRequestEditMode?:
    | ((
        request: Extract<MobileCanvasToHostMessage, { readonly kind: "request_edit_mode" }>,
      ) => void)
    | undefined;
  readonly onCopyText?: ((text: string) => void) | undefined;
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined;
  readonly onOutlineBatch?:
    | ((payload: {
        readonly documentId: string;
        readonly operations: readonly ParsedOutlineBatchOperation[];
      }) => void)
    | undefined;
  readonly onFindMatches?:
    | ((payload: { readonly current: number; readonly total: number }) => void)
    | undefined;
  readonly onOpenLibraryView?:
    | ((payload: {
        readonly viewId?: string | undefined;
        readonly spaceId?: string | undefined;
        readonly query?: string | undefined;
      }) => void)
    | undefined;
  readonly onFlushAck?:
    | ((ack: Extract<MobileCanvasToHostMessage, { kind: "flush_ack" }>) => void)
    | undefined;
  readonly onSessionTokenRotated?:
    | ((ack: Extract<MobileCanvasToHostMessage, { kind: "session_token_rotated" }>) => void)
    | undefined;
  readonly onBridgeAuthMismatch?:
    | ((event: Extract<MobileCanvasToHostMessage, { kind: "bridge_auth_mismatch" }>) => void)
    | undefined;
  readonly onBeforeDocumentSwitch?:
    | ((fromDocId: string, toDocId: string) => Promise<void> | void)
    | undefined;
  readonly onCanvasReset?: (() => void) | undefined;
  readonly onRuntimeError?:
    | ((event: Extract<MobileCanvasToHostMessage, { kind: "runtime_error" }>) => void)
    | undefined;
}

function escapeBridgeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Generates a CSPRNG 32-byte hex session token for one WebView mount.
 * Fails closed when `crypto.getRandomValues` is unavailable instead of degrading to `Math.random()`.
 */
export function createMobileBridgeSessionToken(): string {
  const bytes = new Uint8Array(32);
  const cryptoSource = (
    globalThis as {
      crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (typeof cryptoSource?.getRandomValues !== "function") {
    throw new Error(
      "CSPRNG unavailable: crypto.getRandomValues is required to generate a mobile bridge session token",
    );
  }
  cryptoSource.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Appends the Bridge v2 session token query parameter used by the Web canvas to authenticate
 * native `injectJavaScript` calls.
 */
export function appendMobileBridgeSessionToken(uri: string, sessionToken: string | null | undefined): string {
  const token = sessionToken?.trim();
  if (!token) return uri;
  const separator = uri.includes("?") ? "&" : "?";
  return `${uri}${separator}${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${encodeURIComponent(token)}`;
}

function isPreloadTargetDocId(docId: string): boolean {
  const trimmed = docId.trim();
  return !trimmed || trimmed === MOBILE_EDITOR_PRELOAD_DOC_ID || trimmed === "__preload__";
}

/**
 * Builds the zero-flash `/mobile-editor/$docId` (or `/mobile-editor/preload`) URL with
 * query parameters matching `parseInitialThemeFromSearch` in `@inkade/web`.
 */
export function buildMobileEditorUrl(
  origin: string,
  docId: string,
  theme: MobileCanvasThemePayload,
  options?: { readonly sessionToken?: string | null | undefined },
): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, "");
  const routeSegment = isPreloadTargetDocId(docId)
    ? MOBILE_EDITOR_PRELOAD_DOC_ID
    : encodeURIComponent(docId.trim());

  const params = new URLSearchParams();
  params.set("surface", theme.surface);
  params.set("accent", theme.accent);
  params.set("paper", theme.paperMode);
  params.set("font", theme.readerFont);
  params.set("size", theme.fontSize);
  if (theme.typeset) params.set("typeset", theme.typeset);
  if (theme.motionProfile) params.set("motion", theme.motionProfile);
  if (typeof theme.fontScale === "number" && Number.isFinite(theme.fontScale)) {
    params.set("scale", String(clampCanvasFontScale(theme.fontScale)));
  }

  return appendMobileBridgeSessionToken(
    `${cleanOrigin}/mobile-editor/${routeSegment}?${params.toString()}`,
    options?.sessionToken,
  );
}

/**
 * Serializes a Bridge v2 `MobileHostToCanvasMessage` into a safe `injectJavaScript` snippet
 * calling `window.__INKADE_MOBILE_CANVAS_RECEIVE__` with the per-mount session token and a
 * token-bearing `window.postMessage` fallback.
 */
export function buildInjectHostMessageScript(
  message: MobileHostToCanvasMessage,
  options?: { readonly sessionToken?: string | null | undefined },
): string {
  const safePayload = escapeBridgeInlineJson(message);
  const token = options?.sessionToken?.trim();
  const receiveCall = token
    ? `window.__INKADE_MOBILE_CANVAS_RECEIVE__(msg,${escapeBridgeInlineJson(token)})`
    : "window.__INKADE_MOBILE_CANVAS_RECEIVE__(msg)";
  const fallbackCall = token
    ? `window.postMessage(JSON.stringify({${escapeBridgeInlineJson(MOBILE_BRIDGE_SESSION_TOKEN_FIELD)}:${escapeBridgeInlineJson(token)},message:msg}),"*")`
    : `window.postMessage(JSON.stringify(msg),"*")`;
  return `(function(){try{var msg=${safePayload};if(typeof window.__INKADE_MOBILE_CANVAS_RECEIVE__==="function"){${receiveCall};}else if(typeof window.postMessage==="function"){${fallbackCall};}}catch(_err){}})(); true;`;
}

const MOBILE_CANVAS_MIN_FONT_SCALE = 0.8 as const;
const MOBILE_CANVAS_MAX_FONT_SCALE = 1.6 as const;

/**
 * Clamps the OS/accessibility font scale into the range accepted by the Bridge v2 schema so the
 * canvas never receives a payload the validator would reject.
 */
export function clampCanvasFontScale(fontScale: number | undefined): number {
  if (typeof fontScale !== "number" || !Number.isFinite(fontScale) || fontScale <= 0) return 1;
  return Math.min(MOBILE_CANVAS_MAX_FONT_SCALE, Math.max(MOBILE_CANVAS_MIN_FONT_SCALE, fontScale));
}

/**
 * Maps a resolved React Native `MobileTheme` plus the device/OS text scale into the canonical
 * Bridge v2 canvas theme payload. `fontScale` is the system Accessibility text size
 * (`useWindowDimensions().fontScale`), which the WebView cannot observe on its own.
 */
export function buildThemePayloadFromMobileTheme(
  theme: MobileTheme,
  options?: { readonly fontScale?: number | undefined },
): MobileCanvasThemePayload {
  return {
    surface: theme.surface,
    accent: theme.accentPreset,
    paperMode: theme.paperMode,
    readerFont: theme.readerFont,
    fontSize: theme.fontSize,
    typeset: theme.typesetPreset,
    motionProfile: theme.motionProfile,
    fontScale: clampCanvasFontScale(options?.fontScale),
  };
}

function forwardDispatchSelection(
  message: Extract<MobileCanvasToHostMessage, { readonly kind: "dispatch_selection" }>,
  handlers: MobileCanvasHostEventHandlers,
): void {
  handlers.onDispatchSelection?.({
    documentId: message.documentId,
    quote: message.quote,
    ...(message.intent ? { intent: message.intent } : {}),
    ...(message.prefixContext ? { prefixContext: message.prefixContext } : {}),
    ...(message.suffixContext ? { suffixContext: message.suffixContext } : {}),
  });
}

function dispatchControlOrDraftMessage(
  message: MobileCanvasToHostMessage,
  handlers: MobileCanvasHostEventHandlers,
): boolean {
  switch (message.kind) {
    case "ready":
      handlers.onReady?.(message.documentId);
      return true;
    case "flush_ack":
      handlers.onFlushAck?.(message);
      return true;
    case "session_token_rotated":
      handlers.onSessionTokenRotated?.(message);
      return true;
    case "bridge_auth_mismatch":
      handlers.onBridgeAuthMismatch?.(message);
      return true;
    case "runtime_error":
      handlers.onRuntimeError?.(message);
      return true;
    case "save_markdown":
      handlers.onSaveMarkdown?.({
        documentId: message.documentId,
        markdown: message.markdown,
        expectedVersion: message.expectedVersion,
      });
      return true;
    case "draft_snapshot":
      handlers.onDraftSnapshot?.({
        documentId: message.documentId,
        markdown: message.markdown,
        expectedVersion: message.expectedVersion,
      });
      return true;
    default:
      return false;
  }
}

/**
 * Parses and routes an incoming WebView canvas event through `@inkade/core`'s Bridge v2 validator.
 */
export function dispatchMobileCanvasToHostMessage(
  raw: unknown,
  handlers: MobileCanvasHostEventHandlers,
): MobileCanvasToHostMessage | null {
  const message = parseMobileCanvasMessage(raw);
  if (!message) return null;
  if (dispatchControlOrDraftMessage(message, handlers)) return message;

  switch (message.kind) {
    case "selection_state":
      handlers.onSelectionState?.(message.state);
      break;
    case "trigger_open":
      handlers.onTriggerOpen?.(message.trigger);
      break;
    case "trigger_close":
      handlers.onTriggerClose?.();
      break;
    case "toc_updated":
      handlers.onTocUpdated?.({ documentId: message.documentId, headings: message.headings });
      break;
    case "scroll_direction":
      handlers.onScrollDirection?.({ direction: message.direction, scrollY: message.scrollY });
      break;
    case "scroll_progress":
      handlers.onScrollProgress?.(message.progress);
      break;
    case "scroll_anchor_updated":
      handlers.onScrollAnchorUpdated?.({
        documentId: message.documentId,
        mode: message.mode,
        anchor: message.anchor,
      });
      break;
    case "rewrite_applied":
      handlers.onRewriteApplied?.({
        documentId: message.documentId,
        ...(message.requestId ? { requestId: message.requestId } : {}),
        applied: message.applied,
        ...(message.markdown !== undefined ? { markdown: message.markdown } : {}),
        ...(message.error ? { error: message.error } : {}),
      });
      break;
    case "pdf_study_toggled":
      handlers.onPdfStudyToggled?.({
        activeView: message.activeView,
        ...(message.page !== undefined ? { page: message.page } : {}),
      });
      break;
    case "dirty_state":
      handlers.onDirtyState?.({ documentId: message.documentId, dirty: message.dirty });
      break;
    case "navigate_wikilink":
      handlers.onNavigateWikilink?.(message.target);
      break;
    case "open_ade_binding":
      handlers.onOpenAdeBinding?.({ bindingId: message.bindingId, deepLink: message.deepLink });
      break;
    case "open_marginalia_sheet":
      handlers.onOpenMarginaliaSheet?.({
        documentId: message.documentId,
        commentId: message.commentId,
      });
      break;
    case "dispatch_selection":
      forwardDispatchSelection(message, handlers);
      break;
    case "read_selection_change":
      handlers.onReadSelectionChange?.(message);
      break;
    case "request_edit_mode":
      handlers.onRequestEditMode?.(message);
      break;
    case "copy_text":
      handlers.onCopyText?.(message.text);
      break;
    case "open_external_url":
      handlers.onOpenExternalUrl?.(message.url);
      break;
    case "outline_batch":
      handlers.onOutlineBatch?.({
        documentId: message.documentId,
        operations: message.operations,
      });
      break;
    case "find_matches":
      handlers.onFindMatches?.({ current: message.current, total: message.total });
      break;
    case "open_library_view":
      handlers.onOpenLibraryView?.({
        ...(message.viewId ? { viewId: message.viewId } : {}),
        ...(message.spaceId ? { spaceId: message.spaceId } : {}),
        ...(message.query ? { query: message.query } : {}),
      });
      break;
    default:
      break;
  }

  return message;
}
