import { zodResolver } from "@hookform/resolvers/zod";
import { asSpaceId, type DocumentRecord, type Space, type SpaceId } from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeTemplates } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  extractUrlHostname,
  lookupCaptureUrlTitle,
  parseCaptureTags,
  resolveDefaultInboxSpaceId,
  submitDrawerQuickCapture,
  uploadQuickCaptureAttachment,
} from "../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft, readQuickCaptureDraft, writeQuickCaptureDraft } from "../features/capture/quick-capture-offline.ts";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { resolveDefaultWritableSpaceId, resolveNewDocWorkspaceScope, writeStoredNewDocDraft } from "../features/shell/new-doc-draft.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { extractDetectedUrl } from "../features/shell/super-command-parser.ts";
import { getInkadeClient } from "../lib/api.ts";
import { isImeEvent } from "../lib/shortcuts.ts";
import { useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";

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

export function useQuickCaptureIngest({
  open,
  spaces,
  prefill,
  onClose,
}: {
  readonly open: boolean;
  readonly spaces: readonly Space[];
  readonly prefill: QuickCapturePrefill | null;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const docsQuery = useActiveWorkspaceDocuments({ enabled: open });
  const templatesQuery = useInkadeTemplates(undefined, { enabled: open });

  const [ui, setUi] = useState<{
    readonly showUrlField: boolean;
    readonly showTagsField: boolean;
    readonly ingestSpaceId: SpaceId | "";
    readonly uploadingImage: boolean;
    readonly transcribingAudio: boolean;
    readonly isDraggingImage: boolean;
    readonly ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null;
  }>({
    showUrlField: false, showTagsField: false, ingestSpaceId: "",
    uploadingImage: false, transcribingAudio: false, isDraggingImage: false, ingestedResult: null,
  });

  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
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
  const { reset: resetCaptureForm, getValues: getCaptureValues, setValue: setCaptureValue } = form;
  const watchedTarget = useWatch({ control: form.control, name: "target" });
  const watchedSpaceId = useWatch({ control: form.control, name: "spaceId" });
  const watchedText = useWatch({ control: form.control, name: "text" });
  const watchedSourceUrl = useWatch({ control: form.control, name: "sourceUrl" });
  const watchedTagsText = useWatch({ control: form.control, name: "tagsText" });
  const watchedCaptureAsTodo = useWatch({ control: form.control, name: "captureAsTodo" });
  const watchedMarkForAde = useWatch({ control: form.control, name: "markForAde" });

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const defaultInboxSpaceId = useMemo(() => resolveDefaultInboxSpaceId(activeSpaces) ?? asSpaceId("spc_inbox"), [activeSpaces]);
  const defaultWritableSpaceId = useMemo(() => resolveDefaultWritableSpaceId(activeSpaces, null, prefill?.spaceId), [activeSpaces, prefill?.spaceId]);
  const composerTemplates = useMemo(
    () => (templatesQuery.data ?? []).map((tpl) => ({ id: tpl.id, name: tpl.name, description: tpl.description, contentMarkdown: tpl.contentMarkdown })),
    [templatesQuery.data],
  );

  useEffect(() => {
    if (!open) return;
    const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(Boolean);
    const hasPrefill = Boolean(prefillParts.length > 0 || prefill?.sourceUrl?.trim() || prefill?.target);
    const restored = hasPrefill ? null : readQuickCaptureDraft();
    const nextUrl = prefill?.sourceUrl?.trim() ?? restored?.sourceUrl?.trim() ?? "";
    let nextTarget: QuickCaptureFormValues["target"] = "daily";
    if (prefill?.target) nextTarget = prefill.target;
    else if (prefill?.sourceUrl || restored?.target === "inbox") nextTarget = "inbox";
    else if (restored?.target === "space") nextTarget = "space";

    resetCaptureForm({
      target: nextTarget,
      spaceId: prefill?.spaceId ?? restored?.spaceId ?? defaultWritableSpaceId,
      text: prefillParts.length > 0 ? prefillParts.join("\n\n") : (restored?.text ?? ""),
      sourceUrl: nextUrl, tagsText: restored?.tagsText ?? "",
      captureAsTodo: restored?.captureAsTodo ?? false, markForAde: restored?.markForAde ?? false,
    });
    setUi({
      showUrlField: Boolean(nextUrl), showTagsField: Boolean(restored?.tagsText?.trim()),
      ingestSpaceId: defaultInboxSpaceId, uploadingImage: false, transcribingAudio: false, isDraggingImage: false, ingestedResult: null,
    });
  }, [open, prefill, defaultInboxSpaceId, defaultWritableSpaceId, resetCaptureForm]);

  useEffect(() => {
    if (!open) return;
    writeQuickCaptureDraft({
      target: watchedTarget, spaceId: watchedSpaceId, text: watchedText, sourceUrl: watchedSourceUrl,
      tagsText: watchedTagsText, captureAsTodo: watchedCaptureAsTodo, markForAde: watchedMarkForAde,
    });
  }, [open, watchedCaptureAsTodo, watchedMarkForAde, watchedSourceUrl, watchedSpaceId, watchedTagsText, watchedTarget, watchedText]);

  const detectedUrl = useMemo(() => extractDetectedUrl(watchedSourceUrl, watchedText), [watchedSourceUrl, watchedText]);
  const detectedDomain = useMemo(() => extractUrlHostname(detectedUrl), [detectedUrl]);

  const ingestUrlMutation = useMutation({
    mutationFn: async (urlToIngest: string) => {
      const { text, tagsText, target, spaceId } = getCaptureValues();
      const fallbackSpaceId = target === "space" && spaceId.trim() ? asSpaceId(spaceId.trim()) : ui.ingestSpaceId || defaultInboxSpaceId;
      return getInkadeClient().clips.ingestUrl({ url: urlToIngest, spaceId: fallbackSpaceId, tags: parseCaptureTags(tagsText, text), mirrorImages: true, saveHtmlSnapshot: true });
    },
    onSuccess: (res) => {
      setUi((prev) => ({ ...prev, ingestedResult: res }));
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("dialogs.ingestSuccessTitle"), res.document.title);
    },
    onError: (err) => inkadeNotifier.error(t("dialogs.ingestFailed"), err),
  });

  const submitMutation = useMutation({
    mutationFn: (values: QuickCaptureFormValues) =>
      submitDrawerQuickCapture(getInkadeClient(), {
        values, defaultInboxSpaceId, defaultWritableSpaceId, todayDate: getTodayDailyDate(),
        defaultTitle: t("dialogs.defaultCaptureTitle"), emptyErrorMessage: t("dialogs.quickCaptureEmptyError"),
      }),
    onSuccess: (res, values) => {
      clearQuickCaptureDraft();
      const desc = values.markForAde ? t("dialogs.queuedForAdeHint") : undefined;
      if (res.mode === "daily") {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(res.today) });
        if (res.isTodo) void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
        inkadeNotifier.success(t("dialogs.appendedToDaily"), desc);
      } else {
        void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
        inkadeNotifier.success(t("dialogs.savedToInbox"), desc);
      }
      if (values.markForAde) void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "thread-bindings"] });
      onClose();
    },
    onError: (err) => inkadeNotifier.error(t("dialogs.quickCaptureFailed"), err),
  });

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    if (composerRef.current) {
      composerRef.current.insertText(snippet);
      setCaptureValue("text", composerRef.current.flushMarkdown(), { shouldDirty: true, shouldValidate: true });
      return;
    }
    const prev = getCaptureValues("text");
    setCaptureValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
  }, [getCaptureValues, setCaptureValue]);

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
    if (!submitMutation.isPending && !ui.uploadingImage && nextValues.text.trim()) submitMutation.mutate(nextValues);
  });

  const handleExpandToFullDraft = useCallback(() => {
    const values = getCaptureValues();
    const liveMarkdown = composerRef.current?.flushMarkdown() ?? values.text;
    let targetSpaceId = defaultWritableSpaceId;
    if (values.target === "space" && values.spaceId.trim()) {
      targetSpaceId = asSpaceId(values.spaceId.trim());
    } else if (values.target === "inbox") {
      targetSpaceId = defaultInboxSpaceId;
    }
    const urlNote = values.sourceUrl.trim() ? `\n\n${values.sourceUrl.trim()}` : "";
    const draftKey = `qc_${Date.now().toString(36)}`;
    const scope = resolveNewDocWorkspaceScope(getInkadeClient().getConnectionConfig().baseUrl);
    writeStoredNewDocDraft(scope, { draftKey, kind: "article", spaceId: targetSpaceId, title: "", contentMarkdown: `${liveMarkdown.trim()}${urlNote}`.trim(), tags: parseCaptureTags(values.tagsText, liveMarkdown), properties: null, updatedAt: new Date().toISOString() });
    clearQuickCaptureDraft();
    onClose();
    navigation.openNewDocument?.({ draftKey, spaceId: targetSpaceId, kind: "article" });
  }, [defaultInboxSpaceId, defaultWritableSpaceId, getCaptureValues, navigation, onClose]);

  return {
    form, watchedTarget, watchedSpaceId, watchedText, watchedSourceUrl, watchedTagsText, watchedCaptureAsTodo, watchedMarkForAde,
    activeSpaces, defaultInboxSpaceId, defaultWritableSpaceId, composerDocs: docsQuery.activeDocs, composerTemplates,
    showUrlField: ui.showUrlField, setShowUrlField: (val: React.SetStateAction<boolean>) => setUi((p) => ({ ...p, showUrlField: typeof val === "function" ? val(p.showUrlField) : val })),
    showTagsField: ui.showTagsField, setShowTagsField: (val: React.SetStateAction<boolean>) => setUi((p) => ({ ...p, showTagsField: typeof val === "function" ? val(p.showTagsField) : val })),
    ingestSpaceId: ui.ingestSpaceId, setIngestSpaceId: (ingestSpaceId: SpaceId | "") => setUi((p) => ({ ...p, ingestSpaceId })),
    uploadingImage: ui.uploadingImage, transcribingAudio: ui.transcribingAudio,
    isDraggingImage: ui.isDraggingImage, setIsDraggingImage: (isDraggingImage: boolean) => setUi((p) => ({ ...p, isDraggingImage })),
    ingestedResult: ui.ingestedResult, setIngestedResult: (ingestedResult: { readonly document: DocumentRecord; readonly mirroredImages: number } | null) => setUi((p) => ({ ...p, ingestedResult })),
    detectedUrl, detectedDomain, audioInputRef, composerRef, ingestUrlPending: ingestUrlMutation.isPending, submitPending: submitMutation.isPending,
    onIngestUrl: (url: string) => ingestUrlMutation.mutate(url),
    handleComposerUploadFile: async (file: File) => {
      setUi((p) => ({ ...p, uploadingImage: true }));
      try { const uploaded = await uploadQuickCaptureAttachment(getInkadeClient(), file); return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename }; } finally { setUi((p) => ({ ...p, uploadingImage: false })); }
    },
    handleComposerIngestUrl: async (url: string) => { const res = await ingestUrlMutation.mutateAsync(url); return { title: res.document.title, docId: res.document.id }; },
    handleComposerFetchUrlTitle: (url: string) => lookupCaptureUrlTitle(getInkadeClient(), url),
    handleExpandToFullDraft,
    onTranscribeAudio: (file: File) => {
      setUi((p) => ({ ...p, transcribingAudio: true }));
      void getInkadeClient().ingestAudio.transcribe({ file, filename: file.name, target: watchedTarget === "daily" ? "daily" : "clip", spaceId: defaultInboxSpaceId })
        .then((res) => { insertMarkdownAtCursor(res.text); inkadeNotifier.success(t("ingestHub.audioSuccessToast")); void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }); })
        .catch((err) => inkadeNotifier.error(t("ingestHub.audioFailedToast"), err))
        .finally(() => setUi((p) => ({ ...p, transcribingAudio: false })));
    },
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
