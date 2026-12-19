import {
  asSpaceId,
  safeDecodeUriComponent,
  type AttachmentId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type EntityRef,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskScheduleSlot,
  type WorkflowStateId,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import type { TagChipsInputHandle } from "@inkade/ui";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import type {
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

/** Top-level creation intent (`记一笔` / `建待办`). */
export type QuickCaptureIntent = "note" | "task";

/** Capture destination. `task` intent always fixes destination to `"space"`. */
export type QuickCaptureDestination = "inbox" | "space" | "daily";

export interface RouteCapturePreset {
  readonly intent: QuickCaptureIntent;
  readonly destination: QuickCaptureDestination;
  readonly spaceId?: SpaceId | undefined;
}

export interface PendingCaptureSwitch {
  readonly nextIntent: QuickCaptureIntent;
  readonly nextDestination: QuickCaptureDestination;
  readonly reason: "attachments" | "fields" | "dailyTodo";
}

export type QuickCaptureCreateIntent = "create" | "open" | "dispatch";

export interface QuickCaptureTemplateOption {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly contentMarkdown: string;
}

export const QUICK_CAPTURE_INTENTS: readonly QuickCaptureIntent[] = ["note", "task"];
export const NOTE_CAPTURE_DESTINATIONS: readonly QuickCaptureDestination[] = ["inbox", "space", "daily"];

export interface QuickCapturePrefill {
  readonly intent?: QuickCaptureIntent | undefined;
  readonly destination?: QuickCaptureDestination | undefined;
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
  intent: QuickCaptureIntent;
  destination: QuickCaptureDestination;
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

export function normalizeCaptureDestination(
  intent: QuickCaptureIntent,
  destination: QuickCaptureDestination,
): QuickCaptureDestination {
  return intent === "task" ? "space" : destination;
}

export interface QuickCaptureDraftSlice {
  readonly form: UseFormReturn<QuickCaptureFormValues>;
  readonly intent: QuickCaptureIntent;
  readonly destination: QuickCaptureDestination;
  readonly target: QuickCaptureDestination;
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
  readonly pendingCaptureSwitch: PendingCaptureSwitch | null;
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
  readonly selectIntent: (intent: QuickCaptureIntent) => void;
  readonly selectDestination: (destination: QuickCaptureDestination) => void;
  readonly confirmCaptureSwitch: () => void;
  readonly cancelCaptureSwitch: () => void;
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

const SPACE_ROUTE_ID_REGEX = /^\/spaces\/([^/?#]+)(?:\/|$)/;

/**
 * Resolves route-aware defaults for the 2D `intent × destination` Quick Capture model.
 * Keeps explicit `/spaces/$spaceId` separate from `defaultWritableSpaceId`.
 */
export function resolveRouteCapturePreset(pathname: string): RouteCapturePreset {
  const spaceMatch = SPACE_ROUTE_ID_REGEX.exec(pathname);
  if (spaceMatch?.[1]) {
    const rawId = safeDecodeUriComponent(spaceMatch[1]) ?? spaceMatch[1];
    return { intent: "note", destination: "space", spaceId: asSpaceId(rawId) };
  }
  if (pathname === "/daily" || pathname.startsWith("/daily/")) {
    return { intent: "note", destination: "daily" };
  }
  if (pathname === "/tasks" || pathname.startsWith("/tasks/")) {
    return { intent: "task", destination: "space" };
  }
  return { intent: "note", destination: "inbox" };
}

const DAILY_ROUTE_DATE_REGEX = /^\/daily\/(\d{4}-\d{2}-\d{2})(?:\/|$)/;

/** Extracts the active historical daily date from `/daily/YYYY-MM-DD`, falling back to today. */
export function resolveRouteTargetDailyDate(pathname: string): string {
  const match = DAILY_ROUTE_DATE_REGEX.exec(pathname);
  return match?.[1] ?? getTodayDailyDate();
}

interface InitialDraft {
  readonly formValues: QuickCaptureFormValues;
  readonly nextUrl: string;
  readonly hasTags: boolean;
}

export function resolveInitialQuickCaptureDraft(
  prefill: QuickCapturePrefill | null,
  defaultWritableSpaceId: SpaceId,
  routePreset: RouteCapturePreset,
  restored: StoredQuickCaptureDraft | null,
): InitialDraft {
  const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(Boolean);
  const nextUrl = prefill?.sourceUrl?.trim() ?? restored?.sourceUrl?.trim() ?? "";
  let nextIntent: QuickCaptureIntent = routePreset.intent;
  let nextDestination: QuickCaptureDestination = normalizeCaptureDestination(
    routePreset.intent,
    routePreset.destination,
  );
  if (prefill?.intent) {
    nextIntent = prefill.intent;
    nextDestination = normalizeCaptureDestination(
      prefill.intent,
      prefill.destination ?? routePreset.destination,
    );
  } else if (prefill?.destination) {
    nextIntent = "note";
    nextDestination = prefill.destination;
  } else if (prefill?.sourceUrl) {
    nextIntent = "note";
    nextDestination = "inbox";
  } else if (restored?.intent) {
    nextIntent = restored.intent;
    nextDestination = normalizeCaptureDestination(restored.intent, restored.destination ?? "inbox");
  }
  const explicitSpaceId = prefill?.spaceId ?? (restored?.spaceId || undefined) ?? routePreset.spaceId;
  return {
    nextUrl,
    hasTags: Boolean(restored?.tagsText?.trim()),
    formValues: {
      intent: nextIntent,
      destination: nextDestination,
      spaceId: explicitSpaceId ?? defaultWritableSpaceId,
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
    intent: values.intent,
    destination: normalizeCaptureDestination(values.intent, values.destination),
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
