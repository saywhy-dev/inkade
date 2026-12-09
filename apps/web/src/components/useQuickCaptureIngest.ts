import { zodResolver } from "@hookform/resolvers/zod";
import { asSpaceId, type DocumentRecord, type Space, type SpaceId } from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTemplates } from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useDebounceCallback } from "usehooks-ts";
import { z } from "zod";
import {
  extractUrlHostname,
  lookupCaptureUrlTitle,
  parseCaptureTags,
  resolveDefaultInboxSpaceId,
  uploadQuickCaptureAttachment,
} from "../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft, readQuickCaptureDraft, writeQuickCaptureDraft } from "../features/capture/quick-capture-storage.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { resolveDefaultWritableSpaceId, resolveNewDocWorkspaceScope, writeStoredNewDocDraft } from "../features/shell/new-doc-draft.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { extractDetectedUrl } from "../features/shell/super-command-parser.ts";
import { getInkadeClient } from "../lib/api.ts";
import { isImeEvent } from "../lib/shortcuts.ts";
import { useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";
import { useQuickCaptureMutations } from "./useQuickCaptureMutations.ts";

export interface QuickCapturePrefill {
  readonly target?: "daily" | "inbox" | "space" | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

export interface QuickCaptureFormValues {
  target: "daily" | "inbox" | "space";
  spaceId: string;
  text: string;
  sourceUrl: string;
  tagsText: string;
  captureAsTodo: boolean;
  markForAde: boolean;
}

interface CaptureUiState {
  readonly showUrlField: boolean;
  readonly showTagsField: boolean;
  readonly ingestSpaceId: SpaceId | "";
  readonly uploadingImage: boolean;
  readonly isDraggingImage: boolean;
  readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
}

const INITIAL_CAPTURE_UI: CaptureUiState = {
  showUrlField: false, showTagsField: false, ingestSpaceId: "",
  uploadingImage: false, isDraggingImage: false, ingestedResult: null,
};

function resolveInitialQuickCaptureDraft(
  prefill: QuickCapturePrefill | null,
  defaultWritableSpaceId: SpaceId,
): { readonly formValues: QuickCaptureFormValues; readonly nextUrl: string; readonly hasTags: boolean } {
  const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(Boolean);
  const hasPrefill = Boolean(prefillParts.length > 0 || prefill?.sourceUrl?.trim() || prefill?.target);
  const restored = hasPrefill ? null : readQuickCaptureDraft();
  const nextUrl = prefill?.sourceUrl?.trim() ?? restored?.sourceUrl?.trim() ?? "";
  let nextTarget: QuickCaptureFormValues["target"] = "daily";
  if (prefill?.target) nextTarget = prefill.target;
  else if (prefill?.sourceUrl || restored?.target === "inbox") nextTarget = "inbox";
  else if (restored?.target === "space") nextTarget = "space";
  return {
    nextUrl,
    hasTags: Boolean(restored?.tagsText?.trim()),
    formValues: {
      target: nextTarget,
      spaceId: prefill?.spaceId ?? restored?.spaceId ?? defaultWritableSpaceId,
      text: prefillParts.length > 0 ? prefillParts.join("\n\n") : (restored?.text ?? ""),
      sourceUrl: nextUrl,
      tagsText: restored?.tagsText ?? "",
      captureAsTodo: restored?.captureAsTodo ?? false,
      markForAde: restored?.markForAde ?? false,
    },
  };
}

const QUICK_CAPTURE_DRAFT_DEBOUNCE_MS = 400;

export function useQuickCaptureFormState({
  open,
  prefill,
  defaultInboxSpaceId,
  defaultWritableSpaceId,
  setUi,
}: {
  readonly open: boolean;
  readonly prefill: QuickCapturePrefill | null;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly setUi: React.Dispatch<React.SetStateAction<CaptureUiState>>;
}) {
  const { t } = useInkadeTranslation();
  const schema = useMemo(
    () =>
      z.object({
        target: z.enum(["daily", "inbox", "space"]),
        spaceId: z.string(),
        text: z.string().trim().min(1, t("validation.required")),
        sourceUrl: z.string().refine((val) => !val.trim() || z.url().safeParse(val.trim()).success, { message: t("validation.urlInvalid") }),
        tagsText: z.string(),
        captureAsTodo: z.boolean(),
        markForAde: z.boolean(),
      }),
    [t],
  );
  const form = useForm<QuickCaptureFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { target: "daily", spaceId: "", text: "", sourceUrl: "", tagsText: "", captureAsTodo: false, markForAde: false },
  });
  const { reset, setValue, getValues } = form;
  const watched = useWatch({ control: form.control });
  const watchedTarget = watched.target ?? "daily";
  const watchedSpaceId = watched.spaceId ?? "";
  const watchedText = watched.text ?? "";
  const watchedSourceUrl = watched.sourceUrl ?? "";
  const watchedTagsText = watched.tagsText ?? "";
  const watchedCaptureAsTodo = watched.captureAsTodo ?? false;
  const watchedMarkForAde = watched.markForAde ?? false;

  const watchedValues = useMemo<QuickCaptureFormValues>(
    () => ({
      target: watchedTarget,
      spaceId: watchedSpaceId,
      text: watchedText,
      sourceUrl: watchedSourceUrl,
      tagsText: watchedTagsText,
      captureAsTodo: watchedCaptureAsTodo,
      markForAde: watchedMarkForAde,
    }),
    [watchedCaptureAsTodo, watchedMarkForAde, watchedSourceUrl, watchedSpaceId, watchedTagsText, watchedTarget, watchedText],
  );

  useEffect(() => {
    if (!open) return;
    const init = resolveInitialQuickCaptureDraft(prefill, defaultWritableSpaceId);
    reset(init.formValues);
    setUi({ ...INITIAL_CAPTURE_UI, showUrlField: Boolean(init.nextUrl), showTagsField: init.hasTags, ingestSpaceId: defaultInboxSpaceId });
  }, [open, prefill, defaultInboxSpaceId, defaultWritableSpaceId, setUi, reset]);

  const persistDraft = useCallback((values: QuickCaptureFormValues): void => {
    writeQuickCaptureDraft(values);
  }, []);
  // `useWatch` changes on every keystroke; a synchronous stringify + localStorage write per
  // character is a multi-millisecond main-thread block for a pasted long capture.
  const persistDraftDebounced = useDebounceCallback(
    persistDraft,
    QUICK_CAPTURE_DRAFT_DEBOUNCE_MS,
  );

  useEffect(() => {
    if (!open) return;
    persistDraftDebounced(watchedValues);
  }, [open, persistDraftDebounced, watchedValues]);

  useEffect(() => {
    if (open) return;
    // Closing the drawer must not drop the last few keystrokes.
    persistDraftDebounced.flush();
  }, [open, persistDraftDebounced]);

  useEffect(
    () => () => {
      persistDraftDebounced.flush();
    },
    [persistDraftDebounced],
  );

  return { form, watchedValues, setValue, getValues };
}

export function useQuickCaptureIngest({
  open, spaces, prefill, onClose,
}: {
  readonly open: boolean;
  readonly spaces: readonly Space[];
  readonly prefill: QuickCapturePrefill | null;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const docsQuery = useActiveWorkspaceDocuments({ enabled: open });
  const templatesQuery = useInkadeTemplates(undefined, { enabled: open });
  const [ui, setUi] = useState<CaptureUiState>(INITIAL_CAPTURE_UI);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const defaultInboxSpaceId = useMemo(() => resolveDefaultInboxSpaceId(activeSpaces) ?? asSpaceId("spc_inbox"), [activeSpaces]);
  const defaultWritableSpaceId = useMemo(() => resolveDefaultWritableSpaceId(activeSpaces, null, prefill?.spaceId), [activeSpaces, prefill?.spaceId]);
  const composerTemplates = useMemo(
    () => (templatesQuery.data ?? []).map((tpl) => ({ id: tpl.id, name: tpl.name, description: tpl.description, contentMarkdown: tpl.contentMarkdown })),
    [templatesQuery.data],
  );
  const { form, watchedValues, setValue, getValues } = useQuickCaptureFormState({
    open, prefill, defaultInboxSpaceId, defaultWritableSpaceId, setUi,
  });

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    if (composerRef.current) {
      composerRef.current.insertText(snippet);
      setValue("text", composerRef.current.flushMarkdown(), { shouldDirty: true, shouldValidate: true });
      return;
    }
    const prev = getValues("text");
    setValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
  }, [getValues, setValue]);

  const mutations = useQuickCaptureMutations({
    defaultInboxSpaceId, defaultWritableSpaceId, ingestSpaceId: ui.ingestSpaceId, getValues,
    onIngested: (res) => setUi((prev) => ({ ...prev, ingestedResult: res })),
    onAudioTranscribed: insertMarkdownAtCursor, onClose,
  });

  const uploadImageFiles = useCallback(async (files: readonly File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setUi((prev) => ({ ...prev, uploadingImage: true }));
    try {
      const links: string[] = [];
      for (const file of imageFiles) {
        const uploaded = await uploadQuickCaptureAttachment(getInkadeClient(), file);
        links.push(`![${uploaded.attachment.filename}](${uploaded.downloadUrl})`);
      }
      if (links.length > 0) { insertMarkdownAtCursor(links.join("\n")); inkadeNotifier.success(t("dialogs.imageUploaded")); }
    } catch (err) { inkadeNotifier.error(t("dialogs.imageUploadFailed"), err); } finally { setUi((prev) => ({ ...prev, uploadingImage: false })); }
  }, [insertMarkdownAtCursor, t]);

  const handleCaptureSubmit = form.handleSubmit((values) => {
    const liveMarkdown = composerRef.current?.flushMarkdown();
    const nextValues = liveMarkdown !== undefined ? { ...values, text: liveMarkdown } : values;
    if (!mutations.submitPending && !ui.uploadingImage && nextValues.text.trim()) void mutations.submitCapture(nextValues);
  });

  const handleExpandToFullDraft = useCallback(() => {
    const values = getValues();
    const liveMarkdown = composerRef.current?.flushMarkdown() ?? values.text;
    let targetSpaceId = defaultWritableSpaceId;
    if (values.target === "space" && values.spaceId.trim()) targetSpaceId = asSpaceId(values.spaceId.trim());
    else if (values.target === "inbox") targetSpaceId = defaultInboxSpaceId;
    const urlNote = values.sourceUrl.trim() ? `\n\n${values.sourceUrl.trim()}` : "";
    const draftKey = `qc_${Date.now().toString(36)}`;
    const scope = resolveNewDocWorkspaceScope(getInkadeClient().getConnectionConfig().baseUrl);
    writeStoredNewDocDraft(scope, { draftKey, kind: "article", spaceId: targetSpaceId, title: "", contentMarkdown: `${liveMarkdown.trim()}${urlNote}`.trim(), tags: parseCaptureTags(values.tagsText, liveMarkdown), properties: null, updatedAt: new Date().toISOString() });
    clearQuickCaptureDraft();
    onClose();
    navigation.openNewDocument?.({ draftKey, spaceId: targetSpaceId, kind: "article" });
  }, [defaultInboxSpaceId, defaultWritableSpaceId, getValues, navigation, onClose]);

  const detectedUrl = useMemo(() => extractDetectedUrl(watchedValues.sourceUrl, watchedValues.text), [watchedValues.sourceUrl, watchedValues.text]);
  return {
    form, watchedTarget: watchedValues.target, watchedSpaceId: watchedValues.spaceId, watchedText: watchedValues.text,
    watchedSourceUrl: watchedValues.sourceUrl, watchedTagsText: watchedValues.tagsText,
    watchedCaptureAsTodo: watchedValues.captureAsTodo, watchedMarkForAde: watchedValues.markForAde,
    activeSpaces, defaultInboxSpaceId, defaultWritableSpaceId, composerDocs: docsQuery.activeDocs, composerTemplates,
    showUrlField: ui.showUrlField, setShowUrlField: (val: React.SetStateAction<boolean>) => setUi((p) => ({ ...p, showUrlField: typeof val === "function" ? val(p.showUrlField) : val })),
    showTagsField: ui.showTagsField, setShowTagsField: (val: React.SetStateAction<boolean>) => setUi((p) => ({ ...p, showTagsField: typeof val === "function" ? val(p.showTagsField) : val })),
    ingestSpaceId: ui.ingestSpaceId, setIngestSpaceId: (ingestSpaceId: SpaceId | "") => setUi((p) => ({ ...p, ingestSpaceId })),
    uploadingImage: ui.uploadingImage, transcribingAudio: mutations.transcribeAudioMutation.isPending,
    isDraggingImage: ui.isDraggingImage, setIsDraggingImage: (isDraggingImage: boolean) => setUi((p) => ({ ...p, isDraggingImage })),
    ingestedResult: ui.ingestedResult, setIngestedResult: (ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null) => setUi((p) => ({ ...p, ingestedResult })),
    detectedUrl, detectedDomain: extractUrlHostname(detectedUrl), audioInputRef, composerRef,
    ingestUrlPending: mutations.ingestUrlMutation.isPending, submitPending: mutations.submitPending,
    onIngestUrl: (url: string) => mutations.ingestUrlMutation.mutate(url),
    handleComposerUploadFile: async (file: File) => {
      setUi((p) => ({ ...p, uploadingImage: true }));
      try { const uploaded = await uploadQuickCaptureAttachment(getInkadeClient(), file); return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename }; } finally { setUi((p) => ({ ...p, uploadingImage: false })); }
    },
    handleComposerIngestUrl: async (url: string) => { const res = await mutations.ingestUrlMutation.mutateAsync(url); return { title: res.document.title, docId: res.document.id }; },
    handleComposerFetchUrlTitle: (url: string) => lookupCaptureUrlTitle(getInkadeClient(), url),
    handleExpandToFullDraft,
    onTranscribeAudio: (file: File) => mutations.transcribeAudioMutation.mutate({ file, target: watchedValues.target === "daily" ? "daily" : "clip" }),
    handleCaptureSubmit,
    handleDrop: (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setUi((p) => ({ ...p, isDraggingImage: false }));
      const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (files.length > 0) void uploadImageFiles(files);
    },
    handleFormKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => {
      if (!isImeEvent(event.nativeEvent) && (event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void handleCaptureSubmit(); }
    },
  };
}
