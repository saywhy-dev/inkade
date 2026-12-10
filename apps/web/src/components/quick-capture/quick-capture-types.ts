import type { DocumentRecord, SpaceId, TaskPriority, TaskScheduleSlot } from "@inkade/core";
import type {
  QuickCaptureDraftTarget,
  QuickCaptureFormDraftValues,
  StoredQuickCaptureDraft,
} from "../../features/capture/quick-capture-storage.ts";

/** Unified creation modes (Linear `Create new…` parity): note / task / daily / clip-inbox. */
export type QuickCaptureMode = "note" | "task" | "daily" | "inbox";

export type QuickCaptureCreateIntent = "create" | "open" | "dispatch";

/** Minimal template projection the composer applies without dragging the full workspace record. */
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

export interface CaptureUiState {
  readonly showUrlField: boolean;
  readonly showTagsField: boolean;
  readonly ingestSpaceId: SpaceId | "";
  readonly uploadingImage: boolean;
  readonly isDraggingImage: boolean;
  readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
}

export const INITIAL_CAPTURE_UI: CaptureUiState = {
  showUrlField: false, showTagsField: false, ingestSpaceId: "",
  uploadingImage: false, isDraggingImage: false, ingestedResult: null,
};

/**
 * Capture-engine targets remain the legacy three-way contract (`/api/v1/capture` semantics), while
 * the UI mode gains a `task` variant that feeds the tasks API instead of a document.
 */
export const CAPTURE_TARGET_BY_MODE: Readonly<Record<QuickCaptureMode, "daily" | "inbox" | "space">> = {
  note: "space",
  task: "space",
  daily: "daily",
  inbox: "inbox",
};

/** `/tasks` → task, `/daily` → daily, `/inbox` → inbox, library/spaces → note. */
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

/** Persisted targets keep `task`/`note`, and the legacy `space` label still restores as a note. */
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
