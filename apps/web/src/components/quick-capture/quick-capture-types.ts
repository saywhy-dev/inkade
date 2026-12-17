import type {
  AttachmentId,
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  EntityRef,
  ProjectId,
  ProjectRecord,
  Space,
  SpaceId,
  TaskPriority,
  TaskScheduleSlot,
  WorkflowStateId,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import type { TagChipsInputHandle } from "@inkade/ui";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import type {
  QuickCaptureDraftTarget,
  QuickCaptureFormDraftValues,
  StoredQuickCaptureDraft,
} from "../../features/capture/quick-capture-storage.ts";
import { getTodayDailyDate, shiftDailyDate } from "../../features/shell/dates.ts";
import {
  bindQuickCaptureAttachments,
  formatAttachmentMarkdownLink,
  formatUninsertedAttachmentLinks,
  isImageAttachment,
  isPdfAttachment,
  type AttachmentBindFailure,
  type AttachmentBindOutcome,
  type ReadyComposerAttachment,
} from "./attachment-binding.ts";
import type { RecoverableAttachmentBinding } from "./attachment-recovery.ts";

export {
  bindQuickCaptureAttachments,
  formatAttachmentMarkdownLink,
  formatUninsertedAttachmentLinks,
  isImageAttachment,
  isPdfAttachment,
  type AttachmentBindFailure,
  type AttachmentBindOutcome,
  type ReadyComposerAttachment,
  type RecoverableAttachmentBinding,
};

/**
 * Attachment bindings that did not reach their terminal state. The drawer keeps the local
 * originals and the draft until this clears, so a reclaimed/offline upload can be re-uploaded and
 * bound against the already-committed document (never a second document).
 */
export interface PendingAttachmentRecovery {
  readonly target: EntityRef;
  readonly spaceId?: SpaceId | undefined;
  readonly failures: readonly RecoverableAttachmentBinding[];
}

/** Unified creation modes (Linear `Create new…` parity): note / task / daily / clip-inbox. */
export type QuickCaptureMode = "note" | "task" | "daily" | "inbox";

export type QuickCaptureCreateIntent = "create" | "open" | "dispatch";

export interface QuickCaptureTemplateOption {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly contentMarkdown: string;
}

export const QUICK_CAPTURE_MODES: readonly QuickCaptureMode[] = ["note", "task", "daily", "inbox"];

export interface QuickCapturePrefill {
  readonly target?: "daily" | "inbox" | "space" | "note" | "task" | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly scheduledDate?: string | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

export interface QuickCaptureFormValues {
  mode: QuickCaptureMode;
  spaceId: string;
  projectId: string;
  title: string;
  text: string;
  sourceUrl: string;
  tagsText: string;
  captureAsTodo: boolean;
  markForAde: boolean;
  priority: TaskPriority;
  statusId: string;
  scheduledDate: string;
  scheduledSlot: TaskScheduleSlot | "";
  docKind: "article" | "outline";
  templateId: string;
}

type ComposerAttachmentStatus = "uploading" | "ready" | "error";

export interface PendingComposerAttachment {
  readonly localId: string;
  readonly attachmentId?: AttachmentId | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly downloadUrl?: string | undefined;
  readonly status: ComposerAttachmentStatus;
  readonly insertedInline: boolean;
  readonly errorMessage?: string | undefined;
}

export interface CaptureUiState {
  readonly showUrlField: boolean;
  readonly showTagsField: boolean;
  readonly ingestSpaceId: SpaceId | "";
  readonly isDraggingFiles: boolean;
  readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
  /** Task-mode NLP chips the user dismissed; their phrases stay verbatim in the title. */
  readonly taskDismissedTokenIds: readonly string[];
}

export const INITIAL_CAPTURE_UI: CaptureUiState = {
  showUrlField: false,
  showTagsField: false,
  ingestSpaceId: "",
  isDraggingFiles: false,
  ingestedResult: null,
  taskDismissedTokenIds: [],
};

export const CAPTURE_TARGET_BY_MODE: Readonly<Record<QuickCaptureMode, "daily" | "inbox" | "space">> = {
  note: "space",
  task: "space",
  daily: "daily",
  inbox: "inbox",
};

export interface QuickCaptureDraftSlice {
  readonly form: UseFormReturn<QuickCaptureFormValues>;
  readonly mode: QuickCaptureMode;
  readonly target: "daily" | "inbox" | "space";
  readonly spaceId: string;
  readonly projectId: string;
  readonly title: string;
  readonly text: string;
  readonly sourceUrl: string;
  readonly tagsText: string;
  readonly captureAsTodo: boolean;
  readonly markForAde: boolean;
  readonly priority: TaskPriority;
  readonly statusId: string;
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
  readonly docKind: "article" | "outline";
  readonly templateId: string;
  readonly activeSpaces: readonly Space[];
  readonly activeProjects: readonly ProjectRecord[];
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly composerDocs: readonly DocumentSummary[];
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
  readonly showUrlField: boolean;
  readonly showTagsField: boolean;
  readonly ingestSpaceId: SpaceId | "";
  readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
  readonly taskDismissedTokenIds: readonly string[];
  readonly detectedUrl: string | null;
  readonly detectedDomain: string | null;
  readonly hasDraftContent: boolean;
  readonly isDraggingFiles: boolean;
  readonly targetDailyDate: string;
  readonly pendingModeSwitch: {
    readonly nextMode: QuickCaptureMode;
    readonly reason: "attachments" | "fields";
  } | null;
  readonly expanded: boolean;
  readonly createMore: boolean;
  readonly createdFeedback: boolean;
  readonly submitPending: boolean;
  readonly ingestUrlPending: boolean;
}

export interface QuickCaptureAttachmentsSlice {
  readonly items: readonly PendingComposerAttachment[];
  readonly uploading: boolean;
  readonly singlePdfCandidate: ReadyComposerAttachment | null;
  readonly importingPdf: boolean;
  readonly pendingBindRecovery: PendingAttachmentRecovery | null;
  readonly rebindingAttachments: boolean;
}

export interface QuickCaptureActionsSlice {
  readonly setShowUrlField: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setShowTagsField: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setIngestSpaceId: (spaceId: SpaceId | "") => void;
  readonly setIngestedResult: (
    result: { readonly document: DocumentRecord; readonly mirroredImages: number } | null,
  ) => void;
  readonly setIsDraggingFiles: (dragging: boolean) => void;
  readonly setTaskTokenDismissed: (tokenId: string, dismissed: boolean) => void;
  readonly selectMode: (mode: QuickCaptureMode) => void;
  readonly confirmModeSwitch: () => void;
  readonly cancelModeSwitch: () => void;
  readonly toggleExpanded: () => void;
  readonly toggleCreateMore: (next: boolean) => void;
  readonly applyTemplate: (templateId: string) => void;
  readonly uploadFiles: (files: readonly File[]) => Promise<void>;
  readonly removeAttachment: (localId: string) => void;
  readonly insertAttachmentInline: (localId: string) => void;
  readonly importSinglePdfAsStudy: () => Promise<void>;
  readonly retryAttachmentBind: () => Promise<void>;
  readonly clearAttachments: () => void;
  readonly discardDraft: () => void;
  readonly handleComposerUploadFile: (file: File) => Promise<{ readonly url: string; readonly filename: string }>;
  readonly handleComposerIngestUrl: (url: string) => Promise<{ readonly title: string; readonly docId: DocumentId }>;
  readonly handleComposerFetchUrlTitle: (url: string) => Promise<{ readonly title: string } | null>;
  readonly onIngestUrl: (url: string) => void;
  readonly handleCreateIntent: (intent: QuickCaptureCreateIntent) => Promise<void>;
  readonly handleCaptureSubmit: (event?: React.BaseSyntheticEvent) => Promise<void>;
  readonly handleExpandToFullDraft: () => void;
  readonly resetAfterCreate: () => void;
  readonly consumeExpandInFlight: () => boolean;
  readonly handleFormKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => void;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly attachInputRef: React.RefObject<HTMLInputElement | null>;
  readonly tagsInputRef: React.RefObject<TagChipsInputHandle | null>;
}

export interface QuickCaptureContextValue {
  readonly draft: QuickCaptureDraftSlice;
  readonly attachments: QuickCaptureAttachmentsSlice;
  readonly actions: QuickCaptureActionsSlice;
}

interface ComposerSchedulePreset {
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
}

export type ComposerSchedulePresetId = "today" | "tonight" | "tomorrow" | "this_week" | "anytime";

export function resolveSchedulePreset(preset: ComposerSchedulePresetId): ComposerSchedulePreset {
  const today = getTodayDailyDate();
  if (preset === "anytime") return { scheduledDate: "", scheduledSlot: "" };
  if (preset === "today") return { scheduledDate: today, scheduledSlot: "" };
  if (preset === "tonight") return { scheduledDate: today, scheduledSlot: "evening" };
  if (preset === "tomorrow") return { scheduledDate: shiftDailyDate(today, 1), scheduledSlot: "" };
  return { scheduledDate: shiftDailyDate(today, 3), scheduledSlot: "" };
}

export function resolveRoutePresetMode(pathname: string): QuickCaptureMode {
  if (pathname.startsWith("/tasks")) return "task";
  if (pathname.startsWith("/daily")) return "daily";
  if (pathname.startsWith("/inbox")) return "inbox";
  return "note";
}

const DAILY_ROUTE_DATE_REGEX = /^\/daily\/(\d{4}-\d{2}-\d{2})(?:\/|$)/;

/** Extracts the active historical daily date from `/daily/YYYY-MM-DD`, falling back to today. */
export function resolveRouteTargetDailyDate(pathname: string): string {
  const match = DAILY_ROUTE_DATE_REGEX.exec(pathname);
  return match?.[1] ?? getTodayDailyDate();
}

function normalizePrefillMode(target: QuickCapturePrefill["target"]): QuickCaptureMode | null {
  if (target === "daily") return "daily";
  if (target === "inbox") return "inbox";
  if (target === "task") return "task";
  if (target === "note" || target === "space") return "note";
  return null;
}

function modeFromStoredTarget(target: QuickCaptureDraftTarget): QuickCaptureMode {
  if (target === "daily") return "daily";
  if (target === "inbox") return "inbox";
  if (target === "task") return "task";
  return "note";
}

interface InitialDraft {
  readonly formValues: QuickCaptureFormValues;
  readonly nextUrl: string;
  readonly hasTags: boolean;
}

export function resolveInitialQuickCaptureDraft(
  prefill: QuickCapturePrefill | null,
  defaultWritableSpaceId: SpaceId,
  routePresetMode: QuickCaptureMode,
  restored: StoredQuickCaptureDraft | null,
): InitialDraft {
  const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(Boolean);
  const nextUrl = prefill?.sourceUrl?.trim() ?? restored?.sourceUrl?.trim() ?? "";
  let nextMode: QuickCaptureMode = routePresetMode;
  const prefillMode = normalizePrefillMode(prefill?.target);
  if (prefillMode) nextMode = prefillMode;
  else if (prefill?.sourceUrl) nextMode = "inbox";
  else if (restored?.target) nextMode = modeFromStoredTarget(restored.target);
  return {
    nextUrl,
    hasTags: Boolean(restored?.tagsText?.trim()),
    formValues: {
      mode: nextMode,
      spaceId: prefill?.spaceId ?? restored?.spaceId ?? defaultWritableSpaceId,
      projectId: prefill?.projectId ?? "",
      title: restored?.title ?? "",
      text: prefillParts.length > 0 ? prefillParts.join("\n\n") : (restored?.text ?? ""),
      sourceUrl: nextUrl,
      tagsText: restored?.tagsText ?? "",
      captureAsTodo: restored?.captureAsTodo ?? false,
      markForAde: restored?.markForAde ?? false,
      priority: prefill?.priority ?? "none",
      statusId: prefill?.statusId ?? "",
      scheduledDate: prefill?.scheduledDate ?? "",
      scheduledSlot: prefill?.scheduledSlot ?? "",
      docKind: restored?.docKind ?? "article",
      templateId: "",
    },
  };
}

export function toStoredDraft(values: QuickCaptureFormValues): QuickCaptureFormDraftValues {
  return {
    target: values.mode,
    title: values.title,
    spaceId: values.spaceId,
    text: values.text,
    sourceUrl: values.sourceUrl,
    tagsText: values.tagsText,
    captureAsTodo: values.captureAsTodo,
    markForAde: values.markForAde,
    docKind: values.docKind,
  };
}

export const QUICK_CAPTURE_DRAFT_DEBOUNCE_MS = 400;
