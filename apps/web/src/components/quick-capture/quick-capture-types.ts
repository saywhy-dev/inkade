import {
  asSpaceId,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS as CORE_QUICK_CAPTURE_INTENTS,
  safeDecodeUriComponent,
  type AttachmentId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type EditableDocumentKind,
  type EntityRef,
  type ProjectId,
  type ProjectRecord,
  type QuickCaptureDestination,
  type QuickCaptureIntent,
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
import { getTodayDailyDate } from "../../features/shell/dates.ts";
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
export type { QuickCaptureDestination, QuickCaptureIntent };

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

export const QUICK_CAPTURE_INTENTS: readonly QuickCaptureIntent[] = CORE_QUICK_CAPTURE_INTENTS.values;
export const NOTE_CAPTURE_DESTINATIONS: readonly QuickCaptureDestination[] = QUICK_CAPTURE_DESTINATIONS.values;

export interface QuickCapturePrefill {
  readonly intent?: QuickCaptureIntent | undefined;
  readonly destination?: QuickCaptureDestination | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly linkedDocumentId?: DocumentId | undefined;
  readonly dailyTaskMode?: boolean | undefined;
  readonly unscheduled?: boolean | undefined;
  readonly scheduledDate?: string | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
  readonly showUrlField?: boolean | undefined;
}

export interface QuickCaptureFormValues {
  intent: QuickCaptureIntent;
  destination: QuickCaptureDestination;
  spaceId: string;
  projectId: string;
  linkedDocumentId: string;
  dailyTaskMode: boolean;
  unscheduled: boolean;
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
  docKind: EditableDocumentKind;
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
  return intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Task ? QUICK_CAPTURE_DESTINATIONS.byKey.Space : destination;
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
  readonly docKind: EditableDocumentKind;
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

const SPACE_ROUTE_ID_REGEX = /^\/spaces\/([^/?#]+)(?:\/|$)/;

/**
 * Resolves route-aware defaults for the 2D `intent × destination` Quick Capture model.
 * Keeps explicit `/spaces/$spaceId` separate from `defaultWritableSpaceId`.
 */
export function resolveRouteCapturePreset(pathname: string): RouteCapturePreset {
  const spaceMatch = SPACE_ROUTE_ID_REGEX.exec(pathname);
  if (spaceMatch?.[1]) {
    const rawId = safeDecodeUriComponent(spaceMatch[1]) ?? spaceMatch[1];
    return {
      intent: CORE_QUICK_CAPTURE_INTENTS.byKey.Note,
      destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
      spaceId: asSpaceId(rawId),
    };
  }
  if (pathname === "/daily" || pathname.startsWith("/daily/")) {
    return {
      intent: CORE_QUICK_CAPTURE_INTENTS.byKey.Note,
      destination: QUICK_CAPTURE_DESTINATIONS.byKey.Daily,
    };
  }
  if (pathname === "/tasks" || pathname.startsWith("/tasks/")) {
    return {
      intent: CORE_QUICK_CAPTURE_INTENTS.byKey.Task,
      destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
    };
  }
  return {
    intent: CORE_QUICK_CAPTURE_INTENTS.byKey.Note,
    destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox,
  };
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

function resolveInitialScheduleFields(
  prefill: QuickCapturePrefill | null,
  resolvedUnscheduled: boolean,
  resolvedDailyTaskMode: boolean,
): { readonly scheduledDate: string; readonly scheduledSlot: TaskScheduleSlot | "" } {
  if (resolvedUnscheduled) {
    return { scheduledDate: "", scheduledSlot: "" };
  }
  const scheduledSlot = prefill?.scheduledSlot !== undefined ? prefill.scheduledSlot : "";
  if (prefill?.scheduledDate !== undefined) {
    return { scheduledDate: prefill.scheduledDate, scheduledSlot };
  }
  return {
    scheduledDate: resolvedDailyTaskMode ? getTodayDailyDate() : "",
    scheduledSlot,
  };
}

function resolveInitialDraftBody(params: {
  readonly isTaskIntent: boolean;
  readonly prefillTitle: string;
  readonly prefillText: string;
  readonly prefillParts: readonly string[];
  readonly restoredTitle: string;
  readonly restoredText: string;
}): { readonly title: string; readonly text: string } {
  const { isTaskIntent, prefillTitle, prefillText, prefillParts, restoredTitle, restoredText } = params;
  if (isTaskIntent && prefillTitle) {
    return { title: prefillTitle, text: prefillText };
  }
  return {
    title: restoredTitle,
    text: prefillParts.length > 0 ? prefillParts.join("\n\n") : restoredText,
  };
}

export function resolveInitialQuickCaptureDraft(
  prefill: QuickCapturePrefill | null,
  defaultWritableSpaceId: SpaceId,
  routePreset: RouteCapturePreset,
  restored: StoredQuickCaptureDraft | null,
): InitialDraft {
  const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(
    (part): part is string => Boolean(part),
  );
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
    nextIntent = CORE_QUICK_CAPTURE_INTENTS.byKey.Note;
    nextDestination = prefill.destination;
  } else if (prefill?.sourceUrl) {
    nextIntent = CORE_QUICK_CAPTURE_INTENTS.byKey.Note;
    nextDestination = QUICK_CAPTURE_DESTINATIONS.byKey.Inbox;
  } else if (restored?.intent) {
    nextIntent = restored.intent;
    nextDestination = normalizeCaptureDestination(restored.intent, restored.destination ?? "inbox");
  }
  const explicitSpaceId = prefill?.spaceId ?? (restored?.spaceId || undefined) ?? routePreset.spaceId;
  const isTaskIntent = nextIntent === CORE_QUICK_CAPTURE_INTENTS.byKey.Task;
  const prefillTitle = prefill?.title ? prefill.title.trim() : "";
  const prefillText = prefill?.text ? prefill.text.trim() : "";
  const resolvedUnscheduled = Boolean(prefill?.unscheduled);
  const resolvedDailyTaskMode = Boolean(prefill?.dailyTaskMode);
  const schedule = resolveInitialScheduleFields(prefill, resolvedUnscheduled, resolvedDailyTaskMode);
  const resolvedLinkedDocumentId =
    prefill?.linkedDocumentId !== undefined ? prefill.linkedDocumentId : "";
  const restoredTitle = restored?.title !== undefined ? restored.title : "";
  const restoredText = restored?.text !== undefined ? restored.text : "";
  const body = resolveInitialDraftBody({
    isTaskIntent,
    prefillTitle,
    prefillText,
    prefillParts,
    restoredTitle,
    restoredText,
  });
  return {
    nextUrl,
    hasTags: Boolean(restored?.tagsText?.trim()),
    formValues: {
      intent: nextIntent,
      destination: nextDestination,
      spaceId: explicitSpaceId ?? defaultWritableSpaceId,
      projectId: prefill?.projectId ?? "",
      linkedDocumentId: resolvedLinkedDocumentId,
      dailyTaskMode: resolvedDailyTaskMode,
      unscheduled: resolvedUnscheduled,
      title: body.title,
      text: body.text,
      sourceUrl: nextUrl,
      tagsText: restored?.tagsText ?? "",
      captureAsTodo: restored?.captureAsTodo ?? false,
      markForAde: restored?.markForAde ?? false,
      priority: prefill?.priority ?? "none",
      statusId: prefill?.statusId ?? "",
      scheduledDate: schedule.scheduledDate,
      scheduledSlot: schedule.scheduledSlot,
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
