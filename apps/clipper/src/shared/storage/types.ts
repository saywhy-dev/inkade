import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import type {
  AccentPreset,
  AdeKind,
  ClipperTemplateBehavior,
  CommentColor,
  DocumentId,
  IconPackPreferencePref,
  ReaderFontFamilyPref,
  SpaceId,
  TypesetPreset,
  UiSkinIdPref,
} from "@inkade/core/clipper-lite";
import type { SurfaceTheme, THEME_PREFERENCES } from "@inkade/core/pure";
import type { InkadeLocale } from "@inkade/i18n/locale";

export type ClipExtractionMode = "client-dom" | "server-ingest";
export type ClipperAiProviderKind = "openai-compatible" | "anthropic" | "gemini";
export type ClipperReaderTheme = "light" | "sepia" | "dimmed" | "dark";
export type ClipperReaderFontFamily = ReaderFontFamilyPref;
export type ClipperReaderLineHeight = TypesetPreset;
export type ClipperReaderWidth = "narrow" | "default" | "wide";
export type ClipperSurfaceTheme = SurfaceTheme | typeof THEME_PREFERENCES.byKey.System;
export type ClipperAccentPreset = AccentPreset;

export interface ClipperAiProviderConfig {
  readonly enabled: boolean;
  readonly kind: ClipperAiProviderKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface ClipperSettings {
  readonly serverUrl: string;
  readonly webAppUrl: string;
  readonly token: string;
  readonly defaultSpaceId: SpaceId | "";
  readonly defaultTags: readonly string[];
  readonly clipMode: ClipExtractionMode;
  readonly mirrorImages: boolean;
  readonly autoMirrorImagesAsync: boolean;
  readonly compressImagesToWebp: boolean;
  readonly saveHtmlSnapshot: boolean;
  readonly highlightColor: CommentColor;
  readonly showFloatingToolbar: boolean;
  readonly autoRestoreHighlights: boolean;
  readonly defaultAppendToDaily: boolean;
  readonly defaultAdeKind: AdeKind;
  readonly autoClosePopupOnClip: boolean;
  readonly readerTheme: ClipperReaderTheme;
  readonly readerFontSize: number;
  readonly readerFontFamily: ClipperReaderFontFamily;
  readonly readerLineHeight: ClipperReaderLineHeight;
  readonly readerWidth: ClipperReaderWidth;
  readonly surfaceTheme: ClipperSurfaceTheme;
  readonly accentPreset: ClipperAccentPreset;
  readonly uiSkinId: UiSkinIdPref;
  readonly iconPackPreference: IconPackPreferencePref;
  readonly disabledToolbarDomains: readonly string[];
  readonly locale: InkadeLocale;
  readonly aiProvider: ClipperAiProviderConfig;
}

export interface ClipPageOfflinePayload {
  readonly extracted: ExtractedArticle;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly markdownOverride?: string | undefined;
  readonly personalNote?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly baseVersion?: number | undefined;
  readonly baseContentSha256?: string | undefined;
  readonly updateMetadataOnly?: boolean | undefined;
  readonly mode?: ClipExtractionMode | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly asyncMirror?: boolean | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly appendToDaily?: boolean | undefined;
  readonly dailyLineOverride?: string | undefined;
  readonly tabId?: number | undefined;
  readonly templateBehavior?: ClipperTemplateBehavior | undefined;
  readonly dedupeByUrl?: boolean | undefined;
  readonly preserveExistingTags?: boolean | undefined;
}

export interface SaveHighlightOfflinePayload {
  readonly url: string;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly anchor: {
    readonly quote: string;
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  };
  readonly color?: CommentColor | undefined;
  readonly bodyMarkdown?: string | undefined;
}

export interface AppendDailyOfflinePayload {
  readonly title: string;
  readonly url: string;
  readonly customMarkdown?: string | undefined;
  readonly date?: string | undefined;
}

export interface DispatchAdeOfflinePayload {
  readonly url: string;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly adeKind: AdeKind;
  readonly prompt: string;
  readonly selectionAnchor?:
    | {
        readonly quote: string;
        readonly prefixContext?: string | undefined;
        readonly suffixContext?: string | undefined;
      }
    | undefined;
  readonly appendToDaily?: boolean | undefined;
}

export interface IngestUrlOfflinePayload {
  readonly url: string;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly appendToDaily?: boolean | undefined;
}

export type ClipperOfflineQueueItemStatus = "pending" | "retry_wait" | "dead_letter" | "evicted";

export interface ClipperOfflineQueueItemError {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly message: string;
  readonly at: string;
}

export interface ClipperOfflineQueueItemBase {
  readonly id: string;
  readonly label: string;
  readonly createdAt: string;
  readonly attempts: number;
  readonly status: ClipperOfflineQueueItemStatus;
  readonly nextRetryAt?: string | null | undefined;
  readonly lastError: ClipperOfflineQueueItemError | null;
  readonly targetScope?: string | undefined;
  readonly storageVersion?: number | undefined;
  readonly protocolVersion?: number | undefined;
}

export type ClipperOfflineQueueItem = ClipperOfflineQueueItemBase &
  (
    | { readonly kind: "clip-page"; readonly payload: ClipPageOfflinePayload }
    | { readonly kind: "save-highlight"; readonly payload: SaveHighlightOfflinePayload }
    | { readonly kind: "append-daily"; readonly payload: AppendDailyOfflinePayload }
    | { readonly kind: "dispatch-ade"; readonly payload: DispatchAdeOfflinePayload }
    | { readonly kind: "ingest-url"; readonly payload: IngestUrlOfflinePayload }
  );

export interface PendingPairingSession {
  readonly nonce: string;
  readonly expectedOrigin: string;
  readonly createdAt: number;
}

export interface CachedWorkspaceTags {
  readonly tags: readonly { readonly tag: string; readonly count: number }[];
  readonly fetchedAt: number;
  readonly scopeKey?: string | undefined;
}

export interface PopupDraft {
  readonly url: string;
  readonly title: string;
  readonly tagsCsv: string;
  readonly spaceId: SpaceId | "";
  readonly highlightNote: string;
  readonly aiSummary: string;
  readonly personalNote: string;
  readonly bodyOverride: string;
  readonly savedAt: number;
}

export type SaveOfflineQueueError = "quota_exceeded" | "storage_error";

export type SaveOfflineQueueResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: SaveOfflineQueueError };
