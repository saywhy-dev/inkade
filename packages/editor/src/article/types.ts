import type {
  DocumentAutosaveStatus,
  EditableDocumentKind,
  EffectiveTheme,
  MobileCanvasSelectionState,
  MobileCanvasTrigger,
  MobileEditorCommand,
} from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  CommentColor,
  DocumentArtifactId,
  DocumentId,
  DocumentRecord,
  DocumentTemplate,
  EntityCommentId,
  EntityCommentRecord,
  HighlightColor,
  PersonalPromptTemplate,
  ReaderFontFamilyPref,
  ReaderMeasurePref,
  ReaderPaperModePref,
  SelectionAnchor,
  Space,
  SubmitArtifactCommentInput,
  ThreadBindingId,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import type { DispatchEntityCommentResult } from "../core/marginalia-helpers.ts";
import type { TagColorResolver } from "../core/editor-surface-context.tsx";
import type {
  PromoteChecklistToTaskHandler,
  QuickCreateTaskEmbedHandler,
  TaskEmbedSummary,
} from "../core/task-embed-types.ts";

export type {
  MentionDateCandidate,
  MentionDocumentCandidate,
  SlashCommandCategory,
  SlashCommandItem,
  TriggerCandidate,
  TriggerMatch,
} from "../core/triggers/types.ts";

export type BlockTurnIntoTarget =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "ordered"
  | "task"
  | "blockquote"
  | "code"
  | "callout"
  | "toggle";

export type ImageWidthPreset = "sm" | "md" | "lg" | "full";
export type ImageAlignPreset = "left" | "center" | "right";

export interface ArticleSelectionRange {
  readonly from: number;
  readonly to: number;
}

export interface ExecuteArticleCommandOptions {
  readonly preserveBlur?: boolean | undefined;
  readonly savedSelection?: ArticleSelectionRange | null | undefined;
}

export interface ArticleTriggerInsertInput {
  readonly text: string;
  readonly replaceFrom?: number | undefined;
  readonly replaceTo?: number | undefined;
  readonly activeTrigger?: MobileCanvasTrigger | null | undefined;
}

export interface ArticleFindMatchReport {
  readonly current: number;
  readonly total: number;
}

export interface ArticleFindOptions {
  readonly caseSensitive?: boolean | undefined;
  readonly scrollBehavior?: ScrollBehavior | undefined;
}

export interface ArticleImeSuppressionOptions {
  readonly suppressContentEditable?: boolean | undefined;
}

export interface ArticleEditorHandle {
  readonly focusStart: () => void;
  readonly focusEnd: () => void;
  readonly flushMarkdown: () => string;
  readonly hasPendingChanges: () => boolean;
  readonly getMode: () => "rich" | "source";
  readonly setMode: (mode: "rich" | "source") => void;
  readonly toggleToolbar: () => void;
  readonly replaceRangeWithWikilink: (
    range: { readonly from: number; readonly to: number },
    target: string,
  ) => void;
  readonly replaceExactTextSingleTx?: ((params: {
    readonly originalText: string;
    readonly rewrittenText: string;
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  }) =>
    | { readonly applied: true }
    | {
        readonly applied: false;
        readonly error: "MATCH_NOT_FOUND" | "AMBIGUOUS_MATCH" | "EMPTY_REPLACEMENT";
      }) | undefined;
  readonly executeCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
    options?: ExecuteArticleCommandOptions,
  ) => boolean;
  readonly getSelectionState: (isDirty?: boolean) => MobileCanvasSelectionState;
  readonly getSelectionRange: () => ArticleSelectionRange | null;
  readonly setSelectionRange: (range: ArticleSelectionRange) => boolean;
  readonly detectActiveTrigger: () => MobileCanvasTrigger | null;
  readonly insertAtTrigger: (input: ArticleTriggerInsertInput) => boolean;
  readonly setFindQuery: (query: string, options?: ArticleFindOptions) => ArticleFindMatchReport;
  readonly stepFindMatch: (direction: "next" | "prev") => ArticleFindMatchReport;
  readonly clearFind: () => void;
  readonly setImeSuppressed: (
    suppressed: boolean,
    options?: ArticleImeSuppressionOptions,
  ) => void;
  readonly subscribeSelectionChange: (listener: () => void) => () => void;
}

export interface ArticleEditorProps {
  readonly document: Pick<DocumentRecord, "id" | "title" | "version" | "contentMarkdown" | "kind">;
  readonly editorSessionKey?: string | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly workspaceDocs?: readonly (Pick<
    DocumentRecord,
    "id" | "title" | "slug" | "kind" | "excerpt"
  > & {
    readonly spaceId?: string | undefined;
    readonly tags?: readonly string[] | undefined;
  })[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly activeCommentId?: EntityCommentId | null | undefined;
  readonly onSelectComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string | undefined;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly embeddedTaskSnapshots?: Readonly<Record<string, TaskEmbedSummary>> | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onQuickCreateTask?: QuickCreateTaskEmbedHandler | undefined;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly mentionDocuments?: readonly import("../core/triggers/types.ts").MentionDocumentCandidate[] | undefined;
  readonly templates?: readonly DocumentTemplate[] | undefined;
  readonly hasVersionConflict?: boolean | undefined;
  readonly conflictServerVersion?: number | undefined;
  readonly suppressConflictBanner?: boolean | undefined;
  readonly isDirty?: boolean | undefined;
  readonly serverSyncToken?: string | number | undefined;
  readonly saving?: boolean | undefined;
  readonly autosaveStatus?: DocumentAutosaveStatus | undefined;
  readonly onChangeMarkdown?: ((markdown: string) => void) | undefined;
  readonly onDirtyChange?: (() => void) | undefined;
  readonly onSave?: ((markdown: string, expectedVersion: number) => void) | undefined;
  readonly onResolveConflict?: (() => void) | undefined;
  readonly onUploadFile?: ((file: File) => Promise<{ readonly url: string; readonly filename: string }>) | undefined;
  readonly onUploadError?: ((error: unknown, file: File) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, publicShareToken?: string | null) => void) | undefined;
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly embeddedViewSnapshots?: Readonly<Record<string, ViewQueryResponse>> | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((artifactId: DocumentArtifactId, input: SubmitArtifactCommentInput) => Promise<DispatchEntityCommentResult>) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
  readonly onDispatchAde?: ((payload: {
    readonly anchor: SelectionAnchor;
    readonly instruction?: string | undefined;
  }) => void) | undefined;
  readonly onCreateLinkedDocument?: ((params: {
    readonly title: string;
    readonly kind: EditableDocumentKind;
  }) => Promise<{ readonly id: string; readonly title: string } | null>) | undefined;
  readonly onBindAdeThread?: ((query: string) => void) | undefined;
  readonly onHighlightSelection?: ((input: {
    readonly quote: string;
    readonly color: HighlightColor;
  }) => void) | undefined;
  readonly onAiRewrite?: ((payload: {
    readonly action: string;
    readonly prompt: string;
    readonly selectedText: string;
    readonly fullMarkdown: string;
  }) => Promise<string>) | undefined;
  readonly onAiLookupStream?: ((payload: {
    readonly selectedText: string;
    readonly prompt: string;
    readonly fullMarkdown: string;
    readonly onDelta: (chunk: string, accumulated: string) => void;
    readonly signal: AbortSignal;
  }) => Promise<string>) | undefined;
  readonly onAiMenuActiveChange?: ((active: boolean) => void) | undefined;
  readonly personalPrompts?: readonly PersonalPromptTemplate[] | undefined;
  readonly workspaceId?: string | undefined;
  readonly showAiShortcuts?: boolean | undefined;
  readonly onExitEdit?: (() => void) | undefined;
  /** Called when user presses ArrowUp or Backspace at position 0 to return focus to inline title. */
  readonly onFocusTitle?: (() => void) | undefined;
  /** Strips a leading `# <doc.title>` H1 when rendering inside a workspace that displays an inline title above the canvas. */
  readonly stripDuplicateTitle?: boolean | undefined;
  /** Hide the heavy top chrome bar (mode/version/save strip) for modeless seamless writing. */
  readonly hideTopChrome?: boolean | undefined;
  /** Controlled rich/source mode (optional; falls back to uncontrolled state). */
  readonly mode?: "rich" | "source" | undefined;
  readonly onModeChange?: ((mode: "rich" | "source") => void) | undefined;
  /** Controlled formatting toolbar visibility. */
  readonly showToolbar?: boolean | undefined;
  readonly onShowToolbarChange?: ((show: boolean) => void) | undefined;
  readonly borderless?: boolean | undefined;
  readonly defaultShowToolbar?: boolean | undefined;
  readonly readerFont?: ReaderFontFamilyPref | undefined;
  readonly readerMeasure?: ReaderMeasurePref | undefined;
  readonly paperMode?: ReaderPaperModePref | undefined;
  readonly theme?: EffectiveTheme | undefined;
  readonly readOnly?: boolean | undefined;
  readonly className?: string | undefined;
}
