import {
  asWorkspaceId,
  type AttachmentId,
  type AttachmentRecord,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskScheduleSlot,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import type { SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import { parseCaptureTags } from "../../features/capture/quick-capture-core.ts";
import type {
  QuickCaptureDraftTarget,
  QuickCaptureFormDraftValues,
  StoredQuickCaptureDraft,
} from "../../features/capture/quick-capture-storage.ts";
import { getTodayDailyDate, shiftDailyDate } from "../../features/shell/dates.ts";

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
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

export interface QuickCaptureFormValues {
  mode: QuickCaptureMode;
  spaceId: string;
  title: string;
  text: string;
  sourceUrl: string;
  tagsText: string;
  captureAsTodo: boolean;
  markForAde: boolean;
  priority: TaskPriority;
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

export interface ReadyComposerAttachment {
  readonly localId: string;
  readonly attachmentId: AttachmentId;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly downloadUrl: string;
  readonly insertedInline: boolean;
}

export interface CaptureUiState {
  readonly showUrlField: boolean;
  readonly showTagsField: boolean;
  readonly ingestSpaceId: SpaceId | "";
  readonly isDraggingFiles: boolean;
  readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
}

export const INITIAL_CAPTURE_UI: CaptureUiState = {
  showUrlField: false,
  showTagsField: false,
  ingestSpaceId: "",
  isDraggingFiles: false,
  ingestedResult: null,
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
  readonly title: string;
  readonly text: string;
  readonly sourceUrl: string;
  readonly tagsText: string;
  readonly captureAsTodo: boolean;
  readonly markForAde: boolean;
  readonly priority: TaskPriority;
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
  readonly docKind: "article" | "outline";
  readonly templateId: string;
  readonly activeSpaces: readonly Space[];
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly composerDocs: readonly DocumentSummary[];
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
  readonly showUrlField: boolean;
  readonly showTagsField: boolean;
  readonly ingestSpaceId: SpaceId | "";
  readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
  readonly detectedUrl: string | null;
  readonly detectedDomain: string | null;
  readonly hasDraftContent: boolean;
  readonly isDraggingFiles: boolean;
  readonly expanded: boolean;
  readonly createMore: boolean;
  readonly createdFeedback: boolean;
  readonly submitPending: boolean;
  readonly ingestUrlPending: boolean;
  readonly transcribingAudio: boolean;
}

export interface QuickCaptureAttachmentsSlice {
  readonly items: readonly PendingComposerAttachment[];
  readonly uploading: boolean;
  readonly singlePdfCandidate: ReadyComposerAttachment | null;
  readonly importingPdf: boolean;
}

export interface QuickCaptureActionsSlice {
  readonly setShowUrlField: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setShowTagsField: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setIngestSpaceId: (spaceId: SpaceId | "") => void;
  readonly setIngestedResult: (
    result: { readonly document: DocumentRecord; readonly mirroredImages: number } | null,
  ) => void;
  readonly setIsDraggingFiles: (dragging: boolean) => void;
  readonly selectMode: (mode: QuickCaptureMode) => void;
  readonly toggleExpanded: () => void;
  readonly toggleCreateMore: (next: boolean) => void;
  readonly applyTemplate: (templateId: string) => void;
  readonly uploadFiles: (files: readonly File[]) => Promise<void>;
  readonly removeAttachment: (localId: string) => void;
  readonly insertAttachmentInline: (localId: string) => void;
  readonly importSinglePdfAsStudy: () => Promise<void>;
  readonly clearAttachments: () => void;
  readonly handleComposerUploadFile: (file: File) => Promise<{ readonly url: string; readonly filename: string }>;
  readonly handleComposerIngestUrl: (url: string) => Promise<{ readonly title: string; readonly docId: DocumentId }>;
  readonly handleComposerFetchUrlTitle: (url: string) => Promise<{ readonly title: string } | null>;
  readonly onIngestUrl: (url: string) => void;
  readonly onTranscribeAudio: (file: File) => void;
  readonly handleCreateIntent: (intent: QuickCaptureCreateIntent) => Promise<void>;
  readonly handleCaptureSubmit: (event?: React.BaseSyntheticEvent) => Promise<void>;
  readonly handleExpandToFullDraft: () => void;
  readonly resetAfterCreate: () => void;
  readonly consumeExpandInFlight: () => boolean;
  readonly handleFormKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => void;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly attachInputRef: React.RefObject<HTMLInputElement | null>;
}

export interface QuickCaptureContextValue {
  readonly draft: QuickCaptureDraftSlice;
  readonly attachments: QuickCaptureAttachmentsSlice;
  readonly actions: QuickCaptureActionsSlice;
}

const IMAGE_EXT_PATTERN = /\.(png|jpe?g|gif|webp|avif)$/i;

export function isImageAttachment(mimeType: string, filename: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  return lowerMime.startsWith("image/") || IMAGE_EXT_PATTERN.test(filename.toLowerCase());
}

export function isPdfAttachment(mimeType: string, filename: string): boolean {
  const normalizedMime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  return normalizedMime === "application/pdf" || filename.toLowerCase().endsWith(".pdf");
}

export function formatAttachmentMarkdownLink(params: {
  readonly filename: string;
  readonly downloadUrl: string;
  readonly mimeType: string;
}): string {
  const cleanLabel = params.filename.replace(/[[\]]/g, "").trim() || "attachment";
  const prefix = isImageAttachment(params.mimeType, params.filename) ? "!" : "";
  return `${prefix}[${cleanLabel}](${params.downloadUrl})`;
}

export function formatUninsertedAttachmentLinks(
  attachments: readonly ReadyComposerAttachment[],
): string {
  return attachments
    .filter((att) => !att.insertedInline)
    .map((att) =>
      formatAttachmentMarkdownLink({
        filename: att.filename,
        downloadUrl: att.downloadUrl,
        mimeType: att.mimeType,
      }),
    )
    .join(" ");
}

export async function bindQuickCaptureAttachments(
  client: Pick<InkadeClient, "attachments">,
  documentId: DocumentId,
  attachments: readonly ReadyComposerAttachment[],
  options?: { readonly syncEngine?: SyncEngine | null | undefined; readonly queryClient?: QueryClient | undefined },
): Promise<number> {
  if (attachments.length === 0) return 0;
  const syncEngine = options?.syncEngine ?? null;
  const queryClient = options?.queryClient;
  const key = inkadeQueryKeys.attachments({ documentId });
  if (syncEngine) {
    let failures = 0;
    const nowIso = new Date().toISOString();
    const optimistic: AttachmentRecord[] = [];
    for (const att of attachments) {
      try {
        await syncEngine.enqueueMutation({ kind: "attachment.bind_document", entityId: att.attachmentId, documentId });
        optimistic.push({
          id: att.attachmentId, workspaceId: asWorkspaceId("ws_default"), documentId, mimeType: att.mimeType,
          byteSize: att.byteSize, sha256: "", storageKey: "", filename: att.filename, createdAt: nowIso,
        });
      } catch (err) {
        failures += 1;
        console.warn("[quick-capture] local-first attachment bind enqueue failed", err);
      }
    }
    if (queryClient && optimistic.length > 0) {
      queryClient.setQueryData<readonly AttachmentRecord[]>(key, (prev) => {
        const list = prev ?? [];
        const ids = new Set(list.map((item) => item.id));
        return [...list, ...optimistic.filter((item) => !ids.has(item.id))];
      });
    }
    void syncEngine.syncNow().then(() => { if (queryClient) void queryClient.invalidateQueries({ queryKey: key }); }).catch(() => undefined);
    return failures;
  }
  const results = await Promise.allSettled(attachments.map((att) => client.attachments.bindDocument(att.attachmentId, documentId)));
  const failures = results.filter((res) => {
    if (res.status === "rejected") { console.warn("[quick-capture] attachment bind failed", res.reason); return true; }
    return false;
  }).length;
  if (queryClient) await queryClient.invalidateQueries({ queryKey: key });
  return failures;
}

interface ComposerSchedulePreset {
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
}

export type ComposerSchedulePresetId = "today" | "tonight" | "tomorrow" | "this_week" | "anytime";

export function resolveSchedulePreset(preset: ComposerSchedulePresetId): ComposerSchedulePreset {
  const today = getTodayDailyDate();
  if (preset === "anytime") return { scheduledDate: "", scheduledSlot: "" };
  if (preset === "today") return { scheduledDate: today, scheduledSlot: "today" };
  if (preset === "tonight") return { scheduledDate: today, scheduledSlot: "evening" };
  if (preset === "tomorrow") return { scheduledDate: shiftDailyDate(today, 1), scheduledSlot: "today" };
  return { scheduledDate: shiftDailyDate(today, 3), scheduledSlot: "today" };
}

export function mergeTagText(existing: string, next: string): string {
  const current = parseCaptureTags(existing);
  if (current.some((tag) => tag.toLowerCase() === next.trim().toLowerCase())) return existing;
  return [...current, next.trim()].join(", ");
}

export function removeTagText(existing: string, remove: string): string {
  return parseCaptureTags(existing)
    .filter((tag) => tag.toLowerCase() !== remove.trim().toLowerCase())
    .join(", ");
}

export function resolveRoutePresetMode(pathname: string): QuickCaptureMode {
  if (pathname.startsWith("/tasks")) return "task";
  if (pathname.startsWith("/daily")) return "daily";
  if (pathname.startsWith("/inbox")) return "inbox";
  return "note";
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
      title: restored?.title ?? "",
      text: prefillParts.length > 0 ? prefillParts.join("\n\n") : (restored?.text ?? ""),
      sourceUrl: nextUrl,
      tagsText: restored?.tagsText ?? "",
      captureAsTodo: restored?.captureAsTodo ?? false,
      markForAde: restored?.markForAde ?? false,
      priority: "none",
      scheduledDate: "",
      scheduledSlot: "",
      docKind: "article",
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
  };
}

export const QUICK_CAPTURE_DRAFT_DEBOUNCE_MS = 400;
