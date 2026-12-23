import { z } from "zod";
import { safeExternalUrlSchema } from "./url.ts";
import {
  MOBILE_ACCENT_PRESETS,
  MOBILE_BRIDGE_AUTH_MISMATCH_REASONS,
  MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH,
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  MOBILE_CANVAS_MODES,
  MOBILE_CANVAS_TRIGGER_KINDS,
  MOBILE_EDITOR_COMMANDS,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_PDF_STUDY_VIEWS,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SELECTION_INTENTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  type MobileAccentPreset,
  type MobileBridgeAuthMismatchReason,
  type MobileCanvasMode,
  type MobileCanvasTriggerKind,
  type MobileEditorCommand,
  type MobileMotionProfile,
  type MobilePaperMode,
  type MobilePdfStudyView,
  type MobileReaderFont,
  type MobileReaderFontSize,
  type MobileSelectionIntent,
  type MobileSurfaceTheme,
  type MobileTypesetPreset,
} from "./mobile-bridge-pure.ts";
import {
  accentPresetSchema,
  motionProfileSchema,
  readerFontFamilySchema,
  readerFontSizeSchema,
  readerPaperModeSchema,
  surfaceThemeSchema,
  typesetPresetSchema,
} from "./preferences.ts";
import {
  HUMAN_AGENT_ACTOR_TYPES,
  adeKindSchema,
  adeThreadStatusSchema,
  commentAnchorKindSchema,
  commentColorSchema,
  commentStatusSchema,
  documentKindSchema,
  entityTypeSchema,
  highlightColorSchema,
  outlineBatchOperationSchema,
} from "./types/index.ts";

/**
 * Bridge v2 Zod schemas built strictly from the single-source literals in `mobile-bridge-pure.ts`.
 */
export {
  MOBILE_ACCENT_PRESETS,
  MOBILE_BRIDGE_AUTH_MISMATCH_REASONS,
  MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH,
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  MOBILE_CANVAS_MODES,
  MOBILE_CANVAS_TRIGGER_KINDS,
  MOBILE_EDITOR_COMMANDS,
  MOBILE_MOTION_PROFILES,
  MOBILE_PAPER_MODES,
  MOBILE_PDF_STUDY_VIEWS,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
  MOBILE_SELECTION_INTENTS,
  MOBILE_SURFACE_THEMES,
  MOBILE_TYPESET_PRESETS,
  type MobileAccentPreset,
  type MobileBridgeAuthMismatchReason,
  type MobileCanvasMode,
  type MobileCanvasTriggerKind,
  type MobileEditorCommand,
  type MobileMotionProfile,
  type MobilePaperMode,
  type MobilePdfStudyView,
  type MobileReaderFont,
  type MobileReaderFontSize,
  type MobileSelectionIntent,
  type MobileSurfaceTheme,
  type MobileTypesetPreset,
};

export const mobileBridgeSessionTokenSchema = z.string().min(16).max(256);

export const mobileBridgeAuthMismatchReasonSchema = z.enum(
  MOBILE_BRIDGE_AUTH_MISMATCH_REASONS.values,
);

const mobileBridgeHandshakeFields = {
  protocolVersion: z.literal(MOBILE_BRIDGE_PROTOCOL_VERSION),
  sessionToken: mobileBridgeSessionTokenSchema.optional(),
  bridgeToken: mobileBridgeSessionTokenSchema.optional(),
} as const;

export const mobileBridgeHandshakeSchema = z.object(mobileBridgeHandshakeFields);
export type MobileBridgeHandshake = z.infer<typeof mobileBridgeHandshakeSchema>;

export const mobileSurfaceThemeSchema = surfaceThemeSchema;
export const mobileAccentPresetSchema = accentPresetSchema;
export const mobilePaperModeSchema = readerPaperModeSchema;
export const mobileReaderFontSchema = readerFontFamilySchema;
export const mobileReaderFontSizeSchema = readerFontSizeSchema;
export const mobileTypesetPresetSchema = typesetPresetSchema;
export const mobileMotionProfileSchema = motionProfileSchema;

export const mobileCanvasModeSchema = z.enum(MOBILE_CANVAS_MODES.values);
export const mobileSelectionIntentSchema = z.enum(MOBILE_SELECTION_INTENTS.values);
export const mobileEditorCommandSchema = z.enum(MOBILE_EDITOR_COMMANDS);

export const mobileCanvasThemePayloadSchema = z.object({
  surface: mobileSurfaceThemeSchema,
  accent: mobileAccentPresetSchema,
  paperMode: mobilePaperModeSchema,
  readerFont: mobileReaderFontSchema,
  fontSize: mobileReaderFontSizeSchema,
  typeset: mobileTypesetPresetSchema.optional(),
  motionProfile: mobileMotionProfileSchema.optional(),
  fontScale: z.number().min(0.8).max(1.6).optional(),
});
export type MobileCanvasThemePayload = z.infer<typeof mobileCanvasThemePayloadSchema>;

export const mobileCanvasThreadBindingSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  adeKind: adeKindSchema,
  status: adeThreadStatusSchema,
  deepLink: z.string().nullable().optional(),
  lastSummary: z.string().nullable().optional(),
});
export type MobileCanvasThreadBindingSummary = z.infer<
  typeof mobileCanvasThreadBindingSummarySchema
>;

export const mobileCanvasCommentSummarySchema = z.object({
  id: z.string().min(1),
  anchorKind: commentAnchorKindSchema.default("text_quote"),
  quote: z.string().nullable().optional(),
  color: commentColorSchema,
  bodyMarkdown: z.string(),
  status: commentStatusSchema.default("open"),
});
export type MobileCanvasCommentSummary = z.infer<typeof mobileCanvasCommentSummarySchema>;

export const mobileCanvasOutlineNodeSummarySchema = z.object({
  id: z.string().min(1),
  documentId: z.string().min(1),
  parentNodeId: z.string().min(1).nullable(),
  orderKey: z.string().min(1),
  contentMarkdown: z.string(),
  contentText: z.string().optional(),
  noteMarkdown: z.string().optional(),
  checked: z.boolean().nullable(),
  collapsed: z.boolean().default(false),
  authorType: z.enum(HUMAN_AGENT_ACTOR_TYPES.values).optional(),
  sourceBindingId: z.string().min(1).nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  deletedAt: z.string().nullable().optional(),
});
export type MobileCanvasOutlineNodeSummary = z.infer<
  typeof mobileCanvasOutlineNodeSummarySchema
>;

export const mobileCanvasBreadcrumbItemSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
});
export type MobileCanvasBreadcrumbItem = z.infer<typeof mobileCanvasBreadcrumbItemSchema>;

export const mobileCanvasSelectionStateSchema = z.object({
  activeMarks: z.array(z.string()).default([]),
  activeBlock: z.string().nullable(),
  isOutline: z.boolean(),
  canIndent: z.boolean(),
  canOutdent: z.boolean(),
  canMoveUp: z.boolean(),
  canMoveDown: z.boolean(),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  zoomBreadcrumb: z.array(mobileCanvasBreadcrumbItemSchema).default([]),
  isDirty: z.boolean(),
});
export type MobileCanvasSelectionState = z.infer<typeof mobileCanvasSelectionStateSchema>;

export const mobileCanvasTocHeadingSchema = z.object({
  id: z.string().min(1),
  level: z.number().int().min(1).max(6),
  text: z.string(),
});
export type MobileCanvasTocHeading = z.infer<typeof mobileCanvasTocHeadingSchema>;

export const mobileCanvasTriggerKindSchema = z.enum(MOBILE_CANVAS_TRIGGER_KINDS.values);

export const mobileCanvasTriggerSchema = z.object({
  kind: mobileCanvasTriggerKindSchema,
  query: z.string(),
  from: z.number().int().min(0),
  to: z.number().int().min(0),
});
export type MobileCanvasTrigger = z.infer<typeof mobileCanvasTriggerSchema>;

const mobileCanvasViewportRectSchema = z.object({
  top: z.number().finite().min(-100_000).max(100_000),
  left: z.number().finite().min(-100_000).max(100_000),
  width: z.number().finite().min(0).max(100_000),
  height: z.number().finite().min(0).max(100_000),
});

export const mobileScrollAnchorSchema = z.object({
  progress: z.number().finite().min(0).max(1),
  scrollY: z.number().finite().min(0).optional(),
  headingText: z.string().max(400).optional(),
  textSnippet: z.string().max(240).optional(),
});
export type MobileScrollAnchor = z.infer<typeof mobileScrollAnchorSchema>;

export const mobilePdfStudyViewSchema = z.enum(MOBILE_PDF_STUDY_VIEWS.values);

export const mobileHostToCanvasMessageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("hello"),
    ...mobileBridgeHandshakeFields,
  }),
  z.object({
    kind: z.literal("init"),
    documentId: z.string().min(1),
    title: z.string(),
    documentKind: documentKindSchema,
    markdown: z.string().max(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH),
    version: z.number().int().positive(),
    sourceUrl: z.string().nullable().optional(),
    theme: mobileCanvasThemePayloadSchema,
    mode: mobileCanvasModeSchema,
    bindings: z.array(mobileCanvasThreadBindingSummarySchema).default([]),
    comments: z.array(mobileCanvasCommentSummarySchema).default([]),
    outlineNodes: z.array(mobileCanvasOutlineNodeSummarySchema).optional(),
  }),
  z.object({
    kind: z.literal("theme_change"),
    theme: mobileCanvasThemePayloadSchema,
  }),
  z.object({
    kind: z.literal("document_update"),
    documentId: z.string().min(1),
    title: z.string(),
    documentKind: documentKindSchema.optional(),
    markdown: z.string().max(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH),
    version: z.number().int().positive(),
    sourceUrl: z.string().nullable().optional(),
    mode: mobileCanvasModeSchema.optional(),
    bindings: z.array(mobileCanvasThreadBindingSummarySchema).optional(),
    comments: z.array(mobileCanvasCommentSummarySchema).optional(),
    outlineNodes: z.array(mobileCanvasOutlineNodeSummarySchema).optional(),
  }),
  z.object({
    kind: z.literal("set_mode"),
    mode: mobileCanvasModeSchema,
    preserveScroll: z.boolean().optional(),
    scrollAnchor: mobileScrollAnchorSchema.optional(),
  }),
  z.object({
    kind: z.literal("apply_rewrite"),
    documentId: z.string().min(1),
    originalText: z.string().min(1).max(20_000),
    rewrittenText: z.string().max(40_000),
    expectedVersion: z.number().int().positive().optional(),
    prefixContext: z.string().max(1_000).optional(),
    suffixContext: z.string().max(1_000).optional(),
    requestId: z.string().min(1).max(128).optional(),
  }),
  z.object({
    kind: z.literal("set_pdf_study_view"),
    activeView: mobilePdfStudyViewSchema,
    page: z.number().int().min(1).max(10_000).optional(),
  }),
  z.object({
    kind: z.literal("set_ime_suppressed"),
    suppressed: z.boolean(),
  }),
  z.object({
    kind: z.literal("set_keyboard_inset"),
    insetPx: z.number().finite().min(0).max(1200),
  }),
  z.object({
    kind: z.literal("clear_selection"),
  }),
  z.object({
    kind: z.literal("exec_command"),
    command: mobileEditorCommandSchema,
    payload: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    kind: z.literal("insert_at_trigger"),
    text: z.string(),
    replaceFrom: z.number().int().min(0).optional(),
    replaceTo: z.number().int().min(0).optional(),
  }),
  z.object({
    kind: z.literal("scroll_to_heading"),
    headingId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("flush_now"),
    requestId: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("find_set_query"),
    query: z.string(),
  }),
  z.object({
    kind: z.literal("find_step"),
    direction: z.enum(["next", "prev"]),
  }),
  z.object({
    kind: z.literal("find_close"),
  }),
  z.object({
    kind: z.literal("rotate_session_token"),
    sessionToken: mobileBridgeSessionTokenSchema,
    requestId: z.string().min(1).max(128).optional(),
  }),
]);
export type MobileHostToCanvasMessage = z.infer<typeof mobileHostToCanvasMessageSchema>;

export const mobileCanvasToHostMessageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ready"),
    documentId: z.string().min(1),
    protocolVersion: z.literal(MOBILE_BRIDGE_PROTOCOL_VERSION).optional(),
    sessionToken: mobileBridgeSessionTokenSchema.optional(),
  }),
  z.object({
    kind: z.literal("flush_ack"),
    requestId: z.string().min(1),
    ok: z.boolean(),
    error: z.string().max(2000).optional(),
    protocolVersion: z.literal(MOBILE_BRIDGE_PROTOCOL_VERSION).optional(),
  }),
  z.object({
    kind: z.literal("session_token_rotated"),
    requestId: z.string().min(1).max(128).optional(),
    ok: z.boolean(),
    error: z.string().max(2000).optional(),
    protocolVersion: z.literal(MOBILE_BRIDGE_PROTOCOL_VERSION).optional(),
  }),
  z
    .object({
      kind: z.literal("bridge_auth_mismatch"),
      protocolVersion: z.literal(MOBILE_BRIDGE_PROTOCOL_VERSION).optional(),
      reason: mobileBridgeAuthMismatchReasonSchema,
    })
    .strict(),
  z.object({
    kind: z.literal("runtime_error"),
    documentId: z.string().min(1),
    error: z.string().min(1).max(2000),
    componentStack: z.string().max(2000).optional(),
    protocolVersion: z.literal(MOBILE_BRIDGE_PROTOCOL_VERSION).optional(),
    sessionToken: mobileBridgeSessionTokenSchema.optional(),
  }),
  z.object({
    kind: z.literal("navigate_wikilink"),
    target: z.string().min(1),
  }),
  z.object({
    kind: z.literal("open_ade_binding"),
    bindingId: z.string().min(1),
    deepLink: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal("save_markdown"),
    documentId: z.string().min(1),
    markdown: z.string().max(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH),
    expectedVersion: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal("draft_snapshot"),
    documentId: z.string().min(1),
    markdown: z.string().max(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH),
    expectedVersion: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal("copy_text"),
    text: z.string(),
  }),
  z.object({
    kind: z.literal("scroll_progress"),
    progress: z.number().min(0).max(1),
  }),
  z.object({
    kind: z.literal("dispatch_selection"),
    quote: z.string().min(1),
    documentId: z.string().min(1),
    intent: mobileSelectionIntentSchema.optional(),
    prefixContext: z.string().max(1000).optional(),
    suffixContext: z.string().max(1000).optional(),
    color: z.union([highlightColorSchema, commentColorSchema]).optional(),
    bodyMarkdown: z.string().max(20_000).optional(),
    rect: mobileCanvasViewportRectSchema.optional(),
  }),
  z.object({
    kind: z.literal("read_selection_change"),
    documentId: z.string().min(1),
    active: z.boolean(),
    quote: z.string().max(4000).optional(),
    prefixContext: z.string().max(1000).optional(),
    suffixContext: z.string().max(1000).optional(),
    rect: mobileCanvasViewportRectSchema.optional(),
  }),
  z.object({
    kind: z.literal("request_edit_mode"),
    documentId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("open_external_url"),
    url: safeExternalUrlSchema,
  }),
  z.object({
    kind: z.literal("selection_state"),
    state: mobileCanvasSelectionStateSchema,
  }),
  z.object({
    kind: z.literal("trigger_open"),
    trigger: mobileCanvasTriggerSchema,
  }),
  z.object({
    kind: z.literal("trigger_close"),
  }),
  z.object({
    kind: z.literal("toc_updated"),
    documentId: z.string().min(1),
    headings: z.array(mobileCanvasTocHeadingSchema),
  }),
  z.object({
    kind: z.literal("scroll_direction"),
    direction: z.enum(["up", "down"]),
    scrollY: z.number().min(0),
  }),
  z.object({
    kind: z.literal("scroll_anchor_updated"),
    documentId: z.string().min(1),
    mode: mobileCanvasModeSchema,
    anchor: mobileScrollAnchorSchema,
  }),
  z.object({
    kind: z.literal("rewrite_applied"),
    documentId: z.string().min(1),
    requestId: z.string().min(1).max(128).optional(),
    applied: z.boolean(),
    markdown: z.string().max(MOBILE_BRIDGE_MAX_MARKDOWN_LENGTH).optional(),
    error: z.string().max(2000).optional(),
  }),
  z.object({
    kind: z.literal("pdf_study_toggled"),
    activeView: mobilePdfStudyViewSchema,
    page: z.number().int().min(1).max(10_000).optional(),
  }),
  z.object({
    kind: z.literal("dirty_state"),
    documentId: z.string().min(1),
    dirty: z.boolean(),
  }),
  z.object({
    kind: z.literal("open_marginalia_sheet"),
    documentId: z.string().min(1),
    entityType: entityTypeSchema.optional(),
    entityId: z.string().min(1).optional(),
    commentId: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("outline_batch"),
    documentId: z.string().min(1),
    operations: z.array(outlineBatchOperationSchema),
  }),
  z.object({
    kind: z.literal("find_matches"),
    current: z.number().int().min(0),
    total: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("open_library_view"),
    viewId: z.string().optional(),
    spaceId: z.string().optional(),
    query: z.string().optional(),
  }),
]);
export type MobileCanvasToHostMessage = z.infer<typeof mobileCanvasToHostMessageSchema>;
export type MobileCanvasToHostMessageInput = z.input<typeof mobileCanvasToHostMessageSchema>;
