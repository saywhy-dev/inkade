import {
  ADE_THREAD_STATUSES,
  COMMENT_COLORS,
  COMMENT_STATUSES,
  DOCUMENT_KINDS,
  HUMAN_AGENT_ACTOR_TYPES,
  type AdeThreadStatus,
  type CommentColor,
  type CommentStatus,
  type DocumentKind,
  type EntityType,
  type HighlightColor,
  type HumanAgentActorType,
} from "./domain-constants-pure.ts";
import { TRIGGER_KINDS } from "./triggers/trigger-detection.ts";
import { defineLiteralSet } from "./domain-literals.ts";
import { ignoreExpectedError } from "./errors.ts";
import { parseAdeKind, type AdeKind } from "./hosts-pure.ts";
import {
  ACCENT_PRESETS,
  MOTION_PROFILES,
  READER_FONT_FAMILIES,
  READER_FONT_SIZES,
  READER_PAPER_MODES,
  SURFACE_THEMES,
  TYPESET_PRESETS,
  isEnumValue,
  type AccentPreset,
  type MotionProfile,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderPaperModePref,
  type SurfaceTheme,
  type TypesetPreset,
} from "./preferences-pure.ts";
import { COMMENT_ANCHOR_KINDS, type CommentAnchorKind } from "./types/entity-comment-pure.ts";
import type { OutlineBatchOperation } from "./types/outline.ts";
import { isPlainRecord } from "./utils/object.ts";

/**
 * Zod-free Mobile Bridge v2 constants, DTO types, runtime sink, and strict host-message parser.
 * Single source of truth shared by `@inkade/core/pure`, `mobile-bridge.ts`, `mobile-bridge-runtime.ts`,
 * `@inkade/editor-host`, and `apps/mobile`.
 */

export const MOBILE_BRIDGE_PROTOCOL_VERSION = 2 as const;
export const MOBILE_BRIDGE_SESSION_TOKEN_PARAM = "bridgeToken" as const;
export const MOBILE_BRIDGE_SESSION_TOKEN_FIELD = "__inkade_mobile_bridge_token" as const;
export const MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH = 5 * 1024 * 1024;

export const MOBILE_BRIDGE_AUTH_MISMATCH_REASONS = /*#__PURE__*/ defineLiteralSet([
  "missing_session_token",
  "token_mismatch",
]);
export type MobileBridgeAuthMismatchReason =
  (typeof MOBILE_BRIDGE_AUTH_MISMATCH_REASONS.values)[number];

export const MOBILE_SURFACE_THEMES = SURFACE_THEMES;
export type MobileSurfaceTheme = SurfaceTheme;

export const MOBILE_ACCENT_PRESETS = ACCENT_PRESETS;
export type MobileAccentPreset = AccentPreset;

export const MOBILE_PAPER_MODES = READER_PAPER_MODES;
export type MobilePaperMode = ReaderPaperModePref;

export const MOBILE_READER_FONTS = READER_FONT_FAMILIES;
export type MobileReaderFont = ReaderFontFamilyPref;

export const MOBILE_READER_FONT_SIZES = READER_FONT_SIZES;
export type MobileReaderFontSize = ReaderFontSizePref;

export const MOBILE_TYPESET_PRESETS = TYPESET_PRESETS;
export type MobileTypesetPreset = TypesetPreset;

export const MOBILE_MOTION_PROFILES = MOTION_PROFILES;
export type MobileMotionProfile = MotionProfile;

export const MOBILE_CANVAS_MODES = /*#__PURE__*/ defineLiteralSet(["read", "edit"]);
export type MobileCanvasMode = (typeof MOBILE_CANVAS_MODES.values)[number];

export const MOBILE_SELECTION_INTENTS = /*#__PURE__*/ defineLiteralSet([
  "highlight",
  "annotate",
  "quote",
  "create_task",
  "ask_agent",
]);
export type MobileSelectionIntent = (typeof MOBILE_SELECTION_INTENTS.values)[number];

export const MOBILE_EDITOR_COMMANDS = [
  "bold", "italic", "strike", "code", "heading1", "heading2", "heading3",
  "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "horizontalRule",
  "insert_date", "insert_table", "insert_callout", "toggle_highlight", "insert_divider",
  "backspace", "insert_newline", "edit_link", "indent", "outdent",
  "moveUp", "moveDown", "zoomIn", "zoomOut", "undo", "redo", "blur", "focus",
] as const;
export type MobileEditorCommand = (typeof MOBILE_EDITOR_COMMANDS)[number];

export const MOBILE_CANVAS_TRIGGER_KINDS = /*#__PURE__*/ defineLiteralSet([
  ...TRIGGER_KINDS.values,
  "tag",
]);
export type MobileCanvasTriggerKind = (typeof MOBILE_CANVAS_TRIGGER_KINDS.values)[number];

export const MOBILE_PDF_STUDY_VIEWS = /*#__PURE__*/ defineLiteralSet(["pdf", "outline"]);
export type MobilePdfStudyView = (typeof MOBILE_PDF_STUDY_VIEWS.values)[number];

export const MOBILE_CAPTURE_TARGETS = /*#__PURE__*/ defineLiteralSet(["daily", "inbox", "clip"]);
export type MobileCaptureTarget = (typeof MOBILE_CAPTURE_TARGETS.values)[number];

export interface MobileBridgeHandshake {
  protocolVersion: typeof MOBILE_BRIDGE_PROTOCOL_VERSION;
  sessionToken?: string | undefined;
  bridgeToken?: string | undefined;
}

export interface MobileCanvasThemePayload {
  surface: MobileSurfaceTheme;
  accent: MobileAccentPreset;
  paperMode: MobilePaperMode;
  readerFont: MobileReaderFont;
  fontSize: MobileReaderFontSize;
  typeset?: MobileTypesetPreset | undefined;
  motionProfile?: MobileMotionProfile | undefined;
  fontScale?: number | undefined;
}

export interface MobileCanvasThreadBindingSummary {
  id: string;
  title: string;
  adeKind: AdeKind;
  status: AdeThreadStatus;
  deepLink?: string | null | undefined;
  lastSummary?: string | null | undefined;
}

export interface MobileCanvasCommentSummary {
  id: string;
  anchorKind: CommentAnchorKind;
  quote?: string | null | undefined;
  color: CommentColor;
  bodyMarkdown: string;
  status: CommentStatus;
}

export interface MobileCanvasOutlineNodeSummary {
  id: string;
  documentId: string;
  parentNodeId: string | null;
  orderKey: string;
  contentMarkdown: string;
  contentText?: string | undefined;
  noteMarkdown?: string | undefined;
  checked: boolean | null;
  collapsed: boolean;
  authorType?: HumanAgentActorType | undefined;
  sourceBindingId?: string | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  deletedAt?: string | null | undefined;
}

export interface MobileCanvasBreadcrumbItem {
  id: string;
  label: string;
}

export interface MobileCanvasSelectionState {
  activeMarks: string[];
  activeBlock: string | null;
  isOutline: boolean;
  canIndent: boolean;
  canOutdent: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canUndo: boolean;
  canRedo: boolean;
  zoomBreadcrumb: MobileCanvasBreadcrumbItem[];
  isDirty: boolean;
}

export interface MobileCanvasTocHeading {
  id: string;
  level: number;
  text: string;
}

export interface MobileCanvasTrigger {
  kind: MobileCanvasTriggerKind;
  query: string;
  from: number;
  to: number;
}

export interface MobileCanvasViewportRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface MobileScrollAnchor {
  progress: number;
  scrollY?: number | undefined;
  headingText?: string | undefined;
  textSnippet?: string | undefined;
}

export type MobileHostToCanvasMessage =
  | ({ kind: "hello" } & MobileBridgeHandshake)
  | {
      kind: "init";
      documentId: string;
      title: string;
      documentKind: DocumentKind;
      markdown: string;
      version: number;
      sourceUrl?: string | null | undefined;
      theme: MobileCanvasThemePayload;
      mode: MobileCanvasMode;
      bindings: MobileCanvasThreadBindingSummary[];
      comments: MobileCanvasCommentSummary[];
      outlineNodes?: MobileCanvasOutlineNodeSummary[] | undefined;
    }
  | { kind: "theme_change"; theme: MobileCanvasThemePayload }
  | {
      kind: "document_update";
      documentId: string;
      title: string;
      documentKind?: DocumentKind | undefined;
      markdown: string;
      version: number;
      sourceUrl?: string | null | undefined;
      mode?: MobileCanvasMode | undefined;
      bindings?: MobileCanvasThreadBindingSummary[] | undefined;
      comments?: MobileCanvasCommentSummary[] | undefined;
      outlineNodes?: MobileCanvasOutlineNodeSummary[] | undefined;
    }
  | {
      kind: "set_mode";
      mode: MobileCanvasMode;
      preserveScroll?: boolean | undefined;
      scrollAnchor?: MobileScrollAnchor | undefined;
    }
  | {
      kind: "apply_rewrite";
      documentId: string;
      originalText: string;
      rewrittenText: string;
      expectedVersion?: number | undefined;
      prefixContext?: string | undefined;
      suffixContext?: string | undefined;
      requestId?: string | undefined;
    }
  | { kind: "set_pdf_study_view"; activeView: MobilePdfStudyView; page?: number | undefined }
  | { kind: "set_ime_suppressed"; suppressed: boolean }
  | { kind: "set_keyboard_inset"; insetPx: number }
  | { kind: "clear_selection" }
  | {
      kind: "exec_command";
      command: MobileEditorCommand;
      payload?: Record<string, unknown> | undefined;
    }
  | {
      kind: "insert_at_trigger";
      text: string;
      replaceFrom?: number | undefined;
      replaceTo?: number | undefined;
    }
  | { kind: "scroll_to_heading"; headingId: string }
  | { kind: "flush_now"; requestId?: string | undefined }
  | { kind: "find_set_query"; query: string }
  | { kind: "find_step"; direction: "next" | "prev" }
  | { kind: "find_close" }
  | {
      kind: "rotate_session_token";
      sessionToken: string;
      requestId?: string | undefined;
    };

export type MobileReadSelectionChangeMessage = {
  kind: "read_selection_change";
  documentId: string;
  active: boolean;
  quote?: string | undefined;
  prefixContext?: string | undefined;
  suffixContext?: string | undefined;
  rect?: MobileCanvasViewportRect | undefined;
};

export type MobileCanvasToHostMessage =
  | {
      kind: "ready";
      documentId: string;
      protocolVersion?: typeof MOBILE_BRIDGE_PROTOCOL_VERSION | undefined;
      sessionToken?: string | undefined;
    }
  | {
      kind: "flush_ack";
      requestId: string;
      ok: boolean;
      error?: string | undefined;
      protocolVersion?: typeof MOBILE_BRIDGE_PROTOCOL_VERSION | undefined;
    }
  | {
      kind: "session_token_rotated";
      requestId?: string | undefined;
      ok: boolean;
      error?: string | undefined;
      protocolVersion?: typeof MOBILE_BRIDGE_PROTOCOL_VERSION | undefined;
    }
  | {
      kind: "bridge_auth_mismatch";
      protocolVersion?: typeof MOBILE_BRIDGE_PROTOCOL_VERSION | undefined;
      reason: MobileBridgeAuthMismatchReason;
    }
  | {
      kind: "runtime_error";
      documentId: string;
      error: string;
      componentStack?: string | undefined;
      protocolVersion?: typeof MOBILE_BRIDGE_PROTOCOL_VERSION | undefined;
      sessionToken?: string | undefined;
    }
  | { kind: "navigate_wikilink"; target: string }
  | { kind: "open_ade_binding"; bindingId: string; deepLink?: string | null | undefined }
  | { kind: "save_markdown"; documentId: string; markdown: string; expectedVersion: number }
  | { kind: "draft_snapshot"; documentId: string; markdown: string; expectedVersion: number }
  | { kind: "copy_text"; text: string }
  | { kind: "scroll_progress"; progress: number }
  | {
      kind: "dispatch_selection";
      quote: string;
      documentId: string;
      intent?: MobileSelectionIntent | undefined;
      prefixContext?: string | undefined;
      suffixContext?: string | undefined;
      color?: HighlightColor | CommentColor | undefined;
      bodyMarkdown?: string | undefined;
      rect?: MobileCanvasViewportRect | undefined;
    }
  | MobileReadSelectionChangeMessage
  | { kind: "request_edit_mode"; documentId: string }
  | { kind: "open_external_url"; url: string }
  | {
      kind: "selection_state";
      state: MobileCanvasSelectionState;
    }
  | { kind: "trigger_open"; trigger: MobileCanvasTrigger }
  | { kind: "trigger_close" }
  | { kind: "toc_updated"; documentId: string; headings: MobileCanvasTocHeading[] }
  | { kind: "scroll_direction"; direction: "up" | "down"; scrollY: number }
  | {
      kind: "scroll_anchor_updated";
      documentId: string;
      mode: MobileCanvasMode;
      anchor: MobileScrollAnchor;
    }
  | {
      kind: "rewrite_applied";
      documentId: string;
      requestId?: string | undefined;
      applied: boolean;
      markdown?: string | undefined;
      error?: string | undefined;
    }
  | { kind: "pdf_study_toggled"; activeView: MobilePdfStudyView; page?: number | undefined }
  | { kind: "dirty_state"; documentId: string; dirty: boolean }
  | {
      kind: "open_marginalia_sheet";
      documentId: string;
      entityType?: EntityType | undefined;
      entityId?: string | undefined;
      commentId?: string | undefined;
    }
  | {
      kind: "outline_batch";
      documentId: string;
      operations: OutlineBatchOperation[];
    }
  | { kind: "find_matches"; current: number; total: number }
  | {
      kind: "open_library_view";
      viewId?: string | undefined;
      spaceId?: string | undefined;
      query?: string | undefined;
    };

export type MobileCanvasToHostMessageInput =
  | Exclude<MobileCanvasToHostMessage, { kind: "selection_state" }>
  | {
      kind: "selection_state";
      state: Omit<MobileCanvasSelectionState, "activeMarks" | "zoomBreadcrumb"> & {
        activeMarks?: string[] | undefined;
        zoomBreadcrumb?: MobileCanvasBreadcrumbItem[] | undefined;
      };
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const INVALID = Symbol("invalid");
type Maybe<T> = T | undefined | typeof INVALID;

function assignIfDefined<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}

function isStr(v: unknown, min = 0, max = Number.POSITIVE_INFINITY): v is string {
  return typeof v === "string" && v.length >= min && v.length <= max;
}

function isSessionToken(v: unknown): v is string {
  return isStr(v, 16, 256);
}

function isFiniteNum(v: unknown, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

function isInt(v: unknown, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function optStr(obj: Record<string, unknown>, key: string, min = 0, max = Number.POSITIVE_INFINITY): Maybe<string> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return isStr(v, min, max) ? v : INVALID;
}

function optNullableStr(obj: Record<string, unknown>, key: string, min = 0): Maybe<string | null> {
  const v = obj[key];
  if (v === undefined || v === null) return v;
  return isStr(v, min) ? v : INVALID;
}

function optBool(obj: Record<string, unknown>, key: string): Maybe<boolean> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return typeof v === "boolean" ? v : INVALID;
}

function optInt(obj: Record<string, unknown>, key: string, min: number, max = Number.MAX_SAFE_INTEGER): Maybe<number> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return isInt(v, min, max) ? v : INVALID;
}

function optSessionToken(obj: Record<string, unknown>, key: string): Maybe<string> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return isSessionToken(v) ? v : INVALID;
}

function optEnum<const T extends readonly string[]>(
  obj: Record<string, unknown>,
  key: string,
  allowed: T,
): Maybe<T[number]> {
  const v = obj[key];
  if (v === undefined) return undefined;
  return isEnumValue(allowed, v) ? v : INVALID;
}

function parseArray<T>(raw: unknown, itemParser: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const item of raw) {
    const parsed = itemParser(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseThemePayload(raw: unknown): MobileCanvasThemePayload | null {
  if (!isPlainObject(raw)) return null;
  if (
    !MOBILE_SURFACE_THEMES.is(raw.surface) ||
    !MOBILE_ACCENT_PRESETS.is(raw.accent) ||
    !MOBILE_PAPER_MODES.is(raw.paperMode) ||
    !MOBILE_READER_FONTS.is(raw.readerFont) ||
    !MOBILE_READER_FONT_SIZES.is(raw.fontSize)
  ) {
    return null;
  }
  const typeset = optEnum(raw, "typeset", MOBILE_TYPESET_PRESETS.values);
  const motionProfile = optEnum(raw, "motionProfile", MOBILE_MOTION_PROFILES.values);
  let fontScale: Maybe<number>;
  if (raw.fontScale !== undefined) {
    fontScale = isFiniteNum(raw.fontScale, 0.8, 1.6) ? raw.fontScale : INVALID;
  }
  if (typeset === INVALID || motionProfile === INVALID || fontScale === INVALID) return null;
  const out: MobileCanvasThemePayload = {
    surface: raw.surface,
    accent: raw.accent,
    paperMode: raw.paperMode,
    readerFont: raw.readerFont,
    fontSize: raw.fontSize,
  };
  assignIfDefined(out, "typeset", typeset);
  assignIfDefined(out, "motionProfile", motionProfile);
  assignIfDefined(out, "fontScale", fontScale);
  return out;
}

function parseThreadBindingSummary(raw: unknown): MobileCanvasThreadBindingSummary | null {
  if (!isPlainObject(raw)) return null;
  if (!isStr(raw.id, 1) || typeof raw.title !== "string" || !ADE_THREAD_STATUSES.is(raw.status)) {
    return null;
  }
  const adeKind = parseAdeKind(raw.adeKind);
  const deepLink = optNullableStr(raw, "deepLink");
  const lastSummary = optNullableStr(raw, "lastSummary");
  if (!adeKind || deepLink === INVALID || lastSummary === INVALID) return null;
  const out: MobileCanvasThreadBindingSummary = {
    id: raw.id,
    title: raw.title,
    adeKind,
    status: raw.status,
  };
  assignIfDefined(out, "deepLink", deepLink);
  assignIfDefined(out, "lastSummary", lastSummary);
  return out;
}

function parseCommentSummary(raw: unknown): MobileCanvasCommentSummary | null {
  if (!isPlainObject(raw)) return null;
  if (!isStr(raw.id, 1) || !COMMENT_COLORS.is(raw.color) || typeof raw.bodyMarkdown !== "string") {
    return null;
  }
  let anchorKind: CommentAnchorKind | typeof INVALID = "text_quote";
  if (raw.anchorKind !== undefined) {
    anchorKind = COMMENT_ANCHOR_KINDS.is(raw.anchorKind) ? raw.anchorKind : INVALID;
  }
  let status: CommentStatus | typeof INVALID = "open";
  if (raw.status !== undefined) {
    status = COMMENT_STATUSES.is(raw.status) ? raw.status : INVALID;
  }
  const quote = optNullableStr(raw, "quote");
  if (anchorKind === INVALID || status === INVALID || quote === INVALID) return null;
  const out: MobileCanvasCommentSummary = {
    id: raw.id,
    anchorKind,
    color: raw.color,
    bodyMarkdown: raw.bodyMarkdown,
    status,
  };
  assignIfDefined(out, "quote", quote);
  return out;
}

function parseOutlineNodeSummary(raw: unknown): MobileCanvasOutlineNodeSummary | null {
  if (!isPlainObject(raw)) return null;
  if (
    !isStr(raw.id, 1) ||
    !isStr(raw.documentId, 1) ||
    !(raw.parentNodeId === null || isStr(raw.parentNodeId, 1)) ||
    !isStr(raw.orderKey, 1) ||
    typeof raw.contentMarkdown !== "string" ||
    !(raw.checked === null || typeof raw.checked === "boolean")
  ) {
    return null;
  }
  let collapsed: boolean | typeof INVALID = false;
  if (raw.collapsed !== undefined) {
    collapsed = typeof raw.collapsed === "boolean" ? raw.collapsed : INVALID;
  }
  const contentText = optStr(raw, "contentText");
  const noteMarkdown = optStr(raw, "noteMarkdown");
  const authorType = optEnum(raw, "authorType", HUMAN_AGENT_ACTOR_TYPES.values);
  const sourceBindingId = optNullableStr(raw, "sourceBindingId", 1);
  const createdAt = optStr(raw, "createdAt");
  const updatedAt = optStr(raw, "updatedAt");
  const deletedAt = optNullableStr(raw, "deletedAt");
  if (
    collapsed === INVALID ||
    contentText === INVALID ||
    noteMarkdown === INVALID ||
    authorType === INVALID ||
    sourceBindingId === INVALID ||
    createdAt === INVALID ||
    updatedAt === INVALID ||
    deletedAt === INVALID
  ) {
    return null;
  }
  const out: MobileCanvasOutlineNodeSummary = {
    id: raw.id,
    documentId: raw.documentId,
    parentNodeId: raw.parentNodeId,
    orderKey: raw.orderKey,
    contentMarkdown: raw.contentMarkdown,
    checked: raw.checked,
    collapsed,
  };
  assignIfDefined(out, "contentText", contentText);
  assignIfDefined(out, "noteMarkdown", noteMarkdown);
  assignIfDefined(out, "authorType", authorType);
  assignIfDefined(out, "sourceBindingId", sourceBindingId);
  assignIfDefined(out, "createdAt", createdAt);
  assignIfDefined(out, "updatedAt", updatedAt);
  assignIfDefined(out, "deletedAt", deletedAt);
  return out;
}

function parseScrollAnchor(raw: unknown): MobileScrollAnchor | null {
  if (!isPlainObject(raw) || !isFiniteNum(raw.progress, 0, 1)) return null;
  let scrollY: Maybe<number>;
  if (raw.scrollY !== undefined) {
    scrollY = isFiniteNum(raw.scrollY, 0) ? raw.scrollY : INVALID;
  }
  const headingText = optStr(raw, "headingText", 0, 400);
  const textSnippet = optStr(raw, "textSnippet", 0, 240);
  if (scrollY === INVALID || headingText === INVALID || textSnippet === INVALID) return null;
  const out: MobileScrollAnchor = { progress: raw.progress };
  assignIfDefined(out, "scrollY", scrollY);
  assignIfDefined(out, "headingText", headingText);
  assignIfDefined(out, "textSnippet", textSnippet);
  return out;
}

function parseInitOrUpdate(
  kind: "init" | "document_update",
  record: Record<string, unknown>,
): MobileHostToCanvasMessage | null {
  if (
    !isStr(record.documentId, 1) ||
    typeof record.title !== "string" ||
    !isStr(record.markdown, 0, MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH) ||
    !isInt(record.version, 1)
  ) {
    return null;
  }
  const sourceUrl = optNullableStr(record, "sourceUrl");
  const outlineNodes =
    record.outlineNodes === undefined ? undefined : parseArray(record.outlineNodes, parseOutlineNodeSummary);
  if (sourceUrl === INVALID || outlineNodes === null) return null;

  if (kind === "init") {
    const theme = parseThemePayload(record.theme);
    const bindings = record.bindings === undefined ? [] : parseArray(record.bindings, parseThreadBindingSummary);
    const comments = record.comments === undefined ? [] : parseArray(record.comments, parseCommentSummary);
    if (
      !DOCUMENT_KINDS.is(record.documentKind) ||
      !theme ||
      !MOBILE_CANVAS_MODES.is(record.mode) ||
      !bindings ||
      !comments
    ) {
      return null;
    }
    const out: Extract<MobileHostToCanvasMessage, { kind: "init" }> = {
      kind: "init",
      documentId: record.documentId,
      title: record.title,
      documentKind: record.documentKind,
      markdown: record.markdown,
      version: record.version,
      theme,
      mode: record.mode,
      bindings,
      comments,
    };
    assignIfDefined(out, "sourceUrl", sourceUrl);
    assignIfDefined(out, "outlineNodes", outlineNodes);
    return out;
  }

  const documentKind = optEnum(record, "documentKind", DOCUMENT_KINDS.values);
  const mode = optEnum(record, "mode", MOBILE_CANVAS_MODES.values);
  const bindings = record.bindings === undefined ? undefined : parseArray(record.bindings, parseThreadBindingSummary);
  const comments = record.comments === undefined ? undefined : parseArray(record.comments, parseCommentSummary);
  if (documentKind === INVALID || mode === INVALID || bindings === null || comments === null) return null;
  const out: Extract<MobileHostToCanvasMessage, { kind: "document_update" }> = {
    kind: "document_update",
    documentId: record.documentId,
    title: record.title,
    markdown: record.markdown,
    version: record.version,
  };
  assignIfDefined(out, "documentKind", documentKind);
  assignIfDefined(out, "sourceUrl", sourceUrl);
  assignIfDefined(out, "mode", mode);
  assignIfDefined(out, "bindings", bindings);
  assignIfDefined(out, "comments", comments);
  assignIfDefined(out, "outlineNodes", outlineNodes);
  return out;
}

function parseHelloMessage(record: Record<string, unknown>): MobileHostToCanvasMessage | null {
  if (record.protocolVersion !== MOBILE_BRIDGE_PROTOCOL_VERSION) return null;
  const sessionToken = optSessionToken(record, "sessionToken");
  const bridgeToken = optSessionToken(record, "bridgeToken");
  if (sessionToken === INVALID || bridgeToken === INVALID) return null;
  const out: Extract<MobileHostToCanvasMessage, { kind: "hello" }> = {
    kind: "hello",
    protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
  };
  assignIfDefined(out, "sessionToken", sessionToken);
  assignIfDefined(out, "bridgeToken", bridgeToken);
  return out;
}

function parseSetModeMessage(record: Record<string, unknown>): MobileHostToCanvasMessage | null {
  if (!MOBILE_CANVAS_MODES.is(record.mode)) return null;
  const preserveScroll = optBool(record, "preserveScroll");
  const scrollAnchor = record.scrollAnchor === undefined ? undefined : parseScrollAnchor(record.scrollAnchor);
  if (preserveScroll === INVALID || scrollAnchor === null) return null;
  const out: Extract<MobileHostToCanvasMessage, { kind: "set_mode" }> = {
    kind: "set_mode",
    mode: record.mode,
  };
  assignIfDefined(out, "preserveScroll", preserveScroll);
  assignIfDefined(out, "scrollAnchor", scrollAnchor);
  return out;
}

function parseApplyRewriteMessage(record: Record<string, unknown>): MobileHostToCanvasMessage | null {
  if (
    !isStr(record.documentId, 1) ||
    !isStr(record.originalText, 1, 20_000) ||
    !isStr(record.rewrittenText, 0, 40_000)
  ) {
    return null;
  }
  const expectedVersion = optInt(record, "expectedVersion", 1);
  const prefixContext = optStr(record, "prefixContext", 0, 1_000);
  const suffixContext = optStr(record, "suffixContext", 0, 1_000);
  const requestId = optStr(record, "requestId", 1, 128);
  if (
    expectedVersion === INVALID ||
    prefixContext === INVALID ||
    suffixContext === INVALID ||
    requestId === INVALID
  ) {
    return null;
  }
  const out: Extract<MobileHostToCanvasMessage, { kind: "apply_rewrite" }> = {
    kind: "apply_rewrite",
    documentId: record.documentId,
    originalText: record.originalText,
    rewrittenText: record.rewrittenText,
  };
  assignIfDefined(out, "expectedVersion", expectedVersion);
  assignIfDefined(out, "prefixContext", prefixContext);
  assignIfDefined(out, "suffixContext", suffixContext);
  assignIfDefined(out, "requestId", requestId);
  return out;
}

const HOST_MESSAGE_PARSERS: Readonly<
  Record<string, (record: Record<string, unknown>) => MobileHostToCanvasMessage | null>
> = {
  hello: parseHelloMessage,
  init: (r) => parseInitOrUpdate("init", r),
  theme_change: (r) => {
    const theme = parseThemePayload(r.theme);
    return theme ? { kind: "theme_change", theme } : null;
  },
  document_update: (r) => parseInitOrUpdate("document_update", r),
  set_mode: parseSetModeMessage,
  apply_rewrite: parseApplyRewriteMessage,
  set_pdf_study_view: (r) => {
    const page = optInt(r, "page", 1, 10_000);
    if (!MOBILE_PDF_STUDY_VIEWS.is(r.activeView) || page === INVALID) return null;
    const out: Extract<MobileHostToCanvasMessage, { kind: "set_pdf_study_view" }> = {
      kind: "set_pdf_study_view",
      activeView: r.activeView,
    };
    assignIfDefined(out, "page", page);
    return out;
  },
  set_ime_suppressed: (r) =>
    typeof r.suppressed === "boolean" ? { kind: "set_ime_suppressed", suppressed: r.suppressed } : null,
  set_keyboard_inset: (r) =>
    isFiniteNum(r.insetPx, 0, 1200) ? { kind: "set_keyboard_inset", insetPx: r.insetPx } : null,
  clear_selection: () => ({ kind: "clear_selection" }),
  exec_command: (r) => {
    if (!isEnumValue(MOBILE_EDITOR_COMMANDS, r.command)) return null;
    if (r.payload !== undefined && !isPlainObject(r.payload)) return null;
    const out: Extract<MobileHostToCanvasMessage, { kind: "exec_command" }> = {
      kind: "exec_command",
      command: r.command,
    };
    if (r.payload !== undefined) out.payload = { ...r.payload };
    return out;
  },
  insert_at_trigger: (r) => {
    const replaceFrom = optInt(r, "replaceFrom", 0);
    const replaceTo = optInt(r, "replaceTo", 0);
    if (typeof r.text !== "string" || replaceFrom === INVALID || replaceTo === INVALID) return null;
    const out: Extract<MobileHostToCanvasMessage, { kind: "insert_at_trigger" }> = {
      kind: "insert_at_trigger",
      text: r.text,
    };
    assignIfDefined(out, "replaceFrom", replaceFrom);
    assignIfDefined(out, "replaceTo", replaceTo);
    return out;
  },
  scroll_to_heading: (r) =>
    isStr(r.headingId, 1) ? { kind: "scroll_to_heading", headingId: r.headingId } : null,
  flush_now: (r) => {
    const requestId = optStr(r, "requestId", 1);
    if (requestId === INVALID) return null;
    const out: Extract<MobileHostToCanvasMessage, { kind: "flush_now" }> = { kind: "flush_now" };
    assignIfDefined(out, "requestId", requestId);
    return out;
  },
  find_set_query: (r) => (typeof r.query === "string" ? { kind: "find_set_query", query: r.query } : null),
  find_step: (r) =>
    r.direction === "next" || r.direction === "prev"
      ? { kind: "find_step", direction: r.direction }
      : null,
  find_close: () => ({ kind: "find_close" }),
  rotate_session_token: (r) => {
    const requestId = optStr(r, "requestId", 1, 128);
    if (!isSessionToken(r.sessionToken) || requestId === INVALID) return null;
    const out: Extract<MobileHostToCanvasMessage, { kind: "rotate_session_token" }> = {
      kind: "rotate_session_token",
      sessionToken: r.sessionToken,
    };
    assignIfDefined(out, "requestId", requestId);
    return out;
  },
};

export function unwrapBridgePayload(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as unknown;
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
      return null;
    }
  }
  return raw;
}

/**
 * Zod-free strict validator for incoming host-to-WebView canvas messages at the bridge boundary.
 * Mirrors `mobileHostToCanvasMessageSchema` 1:1 across all 18 discriminated kinds.
 */
export function parseMobileHostMessage(raw: unknown): MobileHostToCanvasMessage | null {
  const unwrapped = unwrapBridgePayload(raw);
  if (!isPlainObject(unwrapped) || typeof unwrapped.kind !== "string") return null;
  if (!Object.hasOwn(HOST_MESSAGE_PARSERS, unwrapped.kind)) return null;
  const parser = HOST_MESSAGE_PARSERS[unwrapped.kind];
  return parser ? parser(unwrapped) : null;
}

/** Single trusted transport for canvas-to-host messages. */
export interface MobileCanvasMessageSink {
  readonly postMessage: (payload: string) => void;
}

let registeredCanvasSink: MobileCanvasMessageSink | null = null;

/**
 * Installs the one transport every canvas surface (`mobile-editor` HUD, reader stages, embedded
 * `inkade-view` blocks) must post through. Hosts register the native WebView bridge once per
 * canvas page mount and clear it on unmount, so no surface ever reaches into
 * `window.ReactNativeWebView` behind the session-token boundary.
 */
export function registerMobileCanvasMessageSink(sink: MobileCanvasMessageSink | null): void {
  registeredCanvasSink = sink;
}

/**
 * Posts a `MobileCanvasToHostMessage` through the registered sink (or the explicit override used
 * by host adapters and unit tests). Returns `false` when no canvas host is attached, which is the
 * normal case for desktop/web rendering of the same editor blocks.
 */
export function postMobileCanvasBridgeMessage(
  message: MobileCanvasToHostMessageInput,
  sink?: MobileCanvasMessageSink | null,
): boolean {
  const target = sink ?? registeredCanvasSink;
  if (!target) return false;
  try {
    target.postMessage(JSON.stringify(message));
    return true;
  } catch (err) {
    ignoreExpectedError(err, "unsupported_platform");
    return false;
  }
}
