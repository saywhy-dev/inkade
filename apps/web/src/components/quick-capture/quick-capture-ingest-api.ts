import type { DocumentRecord, DocumentSummary, Space, SpaceId } from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import type React from "react";
import { extractUrlHostname, lookupCaptureUrlTitle } from "../../features/capture/quick-capture-core.ts";
import { extractDetectedUrl } from "../../features/shell/super-command-parser.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { isImeEvent } from "../../lib/shortcuts.ts";
import type { useQuickCaptureMutations } from "../useQuickCaptureMutations.ts";
import type { useQuickCaptureCommit } from "./use-quick-capture-commit.ts";
import type { useQuickCaptureComposer } from "./use-quick-capture-composer.ts";
import type { useQuickCaptureDocumentCreate } from "./use-quick-capture-document-create.ts";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";
import type { useQuickCaptureTaskCreate } from "./use-quick-capture-task-create.ts";
import {
  CAPTURE_TARGET_BY_MODE,
  type CaptureUiState,
  type QuickCaptureTemplateOption,
} from "./quick-capture-types.ts";

type FormState = ReturnType<typeof useQuickCaptureFormState>;
type Mutations = ReturnType<typeof useQuickCaptureMutations>;
type Composer = ReturnType<typeof useQuickCaptureComposer>;
type TaskCreate = ReturnType<typeof useQuickCaptureTaskCreate>;
type DocumentCreate = ReturnType<typeof useQuickCaptureDocumentCreate>;
type Commit = ReturnType<typeof useQuickCaptureCommit>;

export interface BuildQuickCaptureIngestApiParams {
  readonly ui: CaptureUiState;
  readonly setUi: React.Dispatch<React.SetStateAction<CaptureUiState>>;
  readonly formState: FormState;
  readonly activeSpaces: readonly Space[];
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly composerDocs: readonly DocumentSummary[];
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
  readonly mutations: Mutations;
  readonly composer: Composer;
  readonly taskCreate: TaskCreate;
  readonly documentCreate: DocumentCreate;
  readonly commit: Commit;
  readonly audioInputRef: React.RefObject<HTMLInputElement | null>;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
}

/**
 * Projects the ingest slices into the flat drawer contract consumed by
 * `QuickCaptureFormFields` / `QuickCaptureDrawer`. Assembly lives here so the composition root
 * stays a readable hook instead of a 60-field object literal.
 */
export function buildQuickCaptureIngestApi(params: BuildQuickCaptureIngestApiParams) {
  const { ui, setUi, formState, activeSpaces, defaultInboxSpaceId, defaultWritableSpaceId } = params;
  const { form, watchedValues } = formState;
  const { mutations, composer, taskCreate, documentCreate, commit } = params;
  const { uploadImageFiles, handleComposerUploadFile, applyTemplate } = composer;
  const detectedUrl = extractDetectedUrl(watchedValues.sourceUrl, watchedValues.text);
  const hasDraftContent = Boolean(
    watchedValues.title.trim() ||
      watchedValues.text.trim() ||
      watchedValues.sourceUrl.trim() ||
      watchedValues.tagsText.trim(),
  );

  return {
    form,
    watchedValues,
    watchedMode: watchedValues.mode,
    watchedTarget: CAPTURE_TARGET_BY_MODE[watchedValues.mode],
    watchedSpaceId: watchedValues.spaceId, watchedTitle: watchedValues.title, watchedText: watchedValues.text,
    watchedSourceUrl: watchedValues.sourceUrl, watchedTagsText: watchedValues.tagsText,
    watchedCaptureAsTodo: watchedValues.captureAsTodo, watchedMarkForAde: watchedValues.markForAde,
    watchedPriority: watchedValues.priority, watchedScheduledDate: watchedValues.scheduledDate,
    watchedScheduledSlot: watchedValues.scheduledSlot, watchedDocKind: watchedValues.docKind,
    activeSpaces, defaultInboxSpaceId, defaultWritableSpaceId,
    composerDocs: params.composerDocs, composerTemplates: params.composerTemplates,
    showUrlField: ui.showUrlField,
    setShowUrlField: (val: React.SetStateAction<boolean>) =>
      setUi((p) => ({ ...p, showUrlField: typeof val === "function" ? val(p.showUrlField) : val })),
    showTagsField: ui.showTagsField,
    setShowTagsField: (val: React.SetStateAction<boolean>) =>
      setUi((p) => ({ ...p, showTagsField: typeof val === "function" ? val(p.showTagsField) : val })),
    ingestSpaceId: ui.ingestSpaceId,
    setIngestSpaceId: (ingestSpaceId: SpaceId | "") => setUi((p) => ({ ...p, ingestSpaceId })),
    uploadingImage: ui.uploadingImage, transcribingAudio: mutations.transcribeAudioMutation.isPending,
    isDraggingImage: ui.isDraggingImage,
    setIsDraggingImage: (isDraggingImage: boolean) => setUi((p) => ({ ...p, isDraggingImage })),
    ingestedResult: ui.ingestedResult,
    setIngestedResult: (ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null) =>
      setUi((p) => ({ ...p, ingestedResult })),
    detectedUrl, detectedDomain: extractUrlHostname(detectedUrl),
    audioInputRef: params.audioInputRef, titleInputRef: params.titleInputRef, composerRef: params.composerRef,
    ingestUrlPending: mutations.ingestUrlMutation.isPending,
    submitPending: mutations.submitPending || taskCreate.createTaskMutation.isPending,
    hasDraftContent, createTaskPending: taskCreate.createTaskMutation.isPending,
    resetAfterCreate: commit.resetAfterCreate, applyTemplate, consumeExpandInFlight: commit.consumeExpandInFlight,
    onIngestUrl: (url: string) => mutations.ingestUrlMutation.mutate(url),
    handleComposerUploadFile,
    handleComposerIngestUrl: async (url: string) => {
      const res = await mutations.ingestUrlMutation.mutateAsync(url);
      return { title: res.document.title, docId: res.document.id };
    },
    handleComposerFetchUrlTitle: (url: string) => lookupCaptureUrlTitle(getInkadeClient(), url),
    handleExpandToFullDraft: documentCreate.handleExpandToFullDraft,
    onTranscribeAudio: (file: File) =>
      mutations.transcribeAudioMutation.mutate({ file, target: watchedValues.mode === "daily" ? "daily" : "clip" }),
    handleCaptureSubmit: commit.handleCaptureSubmit,
    handleCreateIntent: commit.handleCreateIntent,
    uploadAttachmentFiles: uploadImageFiles,
    handleDrop: (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setUi((p) => ({ ...p, isDraggingImage: false }));
      const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (files.length > 0) void uploadImageFiles(files);
    },
    handleFormKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => {
      if (!isImeEvent(event.nativeEvent) && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void commit.handleCreateIntent("create");
      }
    },
  };
}
