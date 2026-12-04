import { zodResolver } from "@hookform/resolvers/zod";
import { asSpaceId, type DocumentRecord, extractInlineTags, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import { isImeEvent } from "../features/shell/shortcuts.ts";
import { extractDetectedUrl } from "../features/shell/super-command-parser.ts";
import { getInkadeClient } from "../lib/api.ts";
import { showErrorToast, showSuccessToast } from "../lib/undo.ts";

export interface QuickCapturePrefill {
  readonly target?: "daily" | "inbox" | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

export interface QuickCaptureFormValues {
  target: "daily" | "inbox";
  text: string;
  sourceUrl: string;
  tagsText: string;
  captureAsTodo: boolean;
  markForAde: boolean;
}

function parseTagsInput(raw: string): string[] {
  return raw.split(/[,\s]+/).map((tagItem) => tagItem.trim().replace(/^#/, "")).filter(Boolean);
}

async function submitQuickCaptureNote(
  values: QuickCaptureFormValues,
  defaultInboxSpaceId: SpaceId,
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
  const client = getInkadeClient();
  const trimmed = values.text.trim();
  if (!trimmed) throw new Error(t("dialogs.quickCaptureEmptyError"));
  const inlineTags = extractInlineTags(trimmed);
  const inlineSet = new Set(inlineTags.map((item) => item.toLowerCase()));
  const manualTags = parseTagsInput(values.tagsText);
  const extraTagsForDaily = manualTags.filter((tagItem) => !inlineSet.has(tagItem.toLowerCase()));
  const mergedTags = [...new Set([...inlineTags, ...manualTags])];

  if (values.target === "daily") {
    const today = getTodayDailyDate();
    const daily = await client.documents.getDaily(today);
    const tagSuffix = extraTagsForDaily.length > 0 ? ` ${extraTagsForDaily.map((i) => `#${i}`).join(" ")}` : "";
    const urlSuffix = values.sourceUrl.trim() ? ` (${values.sourceUrl.trim()})` : "";
    const isTodo = values.captureAsTodo || values.markForAde;
    const node = await client.outlineNodes.create({
      documentId: daily.document.id,
      parentNodeId: null,
      contentMarkdown: `${trimmed}${urlSuffix}${tagSuffix}`,
      checked: isTodo ? false : null,
    });
    if (values.markForAde) {
      await client.threadBindings.upsert({
        documentId: daily.document.id,
        nodeId: node.id,
        adeKind: "any",
        externalThreadId: `thr_pending_${Date.now().toString(36)}`,
        title: trimmed.slice(0, 80),
        status: "queued",
        lastSummary: trimmed,
        unreadResult: false,
      });
    }
    return { mode: "daily" as const, today, isTodo };
  }

  const firstLine = trimmed.split("\n")[0]?.trim() || t("dialogs.defaultCaptureTitle");
  const title = firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
  const doc = await client.documents.create({
    spaceId: defaultInboxSpaceId,
    kind: "clip",
    title,
    contentMarkdown: trimmed,
    tags: mergedTags,
    ...(values.sourceUrl.trim() ? { sourceUrl: values.sourceUrl.trim() } : {}),
  });
  if (values.markForAde) {
    await client.threadBindings.upsert({
      documentId: doc.id,
      nodeId: null,
      adeKind: "any",
      externalThreadId: `thr_pending_${Date.now().toString(36)}`,
      title,
      status: "queued",
      lastSummary: trimmed.slice(0, 240),
      unreadResult: false,
    });
  }
  return { mode: "inbox" as const, isTodo: false };
}

function useQuickCaptureMutations(params: {
  readonly defaultInboxSpaceId: SpaceId;
  readonly ingestSpaceId: SpaceId | "";
  readonly getValues: () => QuickCaptureFormValues;
  readonly setIngestedResult: (res: { readonly document: DocumentRecord; readonly mirroredImages: number } | null) => void;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  const ingestUrlMutation = useMutation({
    mutationFn: async (urlToIngest: string) => {
      const { text, tagsText } = params.getValues();
      const tags = [...new Set([...extractInlineTags(text), ...parseTagsInput(tagsText)])];
      return getInkadeClient().clips.ingestUrl({
        url: urlToIngest,
        spaceId: params.ingestSpaceId || params.defaultInboxSpaceId,
        tags,
        mirrorImages: true,
        saveHtmlSnapshot: true,
      });
    },
    onSuccess: (res) => {
      params.setIngestedResult(res);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      showSuccessToast(t("dialogs.ingestSuccessTitle"), res.document.title);
    },
    onError: (err) => showErrorToast(t("dialogs.ingestFailed"), err),
  });

  const submitMutation = useMutation({
    mutationFn: (values: QuickCaptureFormValues) => submitQuickCaptureNote(values, params.defaultInboxSpaceId, t),
    onSuccess: (res, values) => {
      if (res.mode === "daily") {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(res.today) });
        if (res.isTodo) void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
        showSuccessToast(t("dialogs.appendedToDaily"), values.markForAde ? t("dialogs.queuedForAdeHint") : undefined);
      } else {
        void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
        showSuccessToast(t("dialogs.savedToInbox"), values.markForAde ? t("dialogs.queuedForAdeHint") : undefined);
      }
      if (values.markForAde) void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "thread-bindings"] });
      params.onClose();
    },
    onError: (err) => showErrorToast(t("dialogs.quickCaptureFailed"), err),
  });

  return { ingestUrlMutation, submitMutation };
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
  const queryClient = useQueryClient();
  const [showUrlField, setShowUrlField] = useState(false);
  const [showTagsField, setShowTagsField] = useState(false);
  const [ingestSpaceId, setIngestSpaceId] = useState<SpaceId | "">("");
  const [uploadingImage, setUploadingImage] = useState(false);
  const [transcribingAudio, setTranscribingAudio] = useState(false);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [ingestedResult, setIngestedResult] = useState<{ readonly document: DocumentRecord; readonly mirroredImages: number } | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        target: z.enum(["daily", "inbox"]),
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
    defaultValues: { target: "daily", text: "", sourceUrl: "", tagsText: "", captureAsTodo: false, markForAde: false },
  });
  const { reset: resetCaptureForm, getValues: getCaptureValues, setValue: setCaptureValue } = form;
  const watchedTarget = useWatch({ control: form.control, name: "target" });
  const watchedText = useWatch({ control: form.control, name: "text" });
  const watchedSourceUrl = useWatch({ control: form.control, name: "sourceUrl" });
  const watchedTagsText = useWatch({ control: form.control, name: "tagsText" });
  const watchedCaptureAsTodo = useWatch({ control: form.control, name: "captureAsTodo" });
  const watchedMarkForAde = useWatch({ control: form.control, name: "markForAde" });

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const defaultInboxSpaceId = useMemo(
    () => activeSpaces.find((s) => s.slug === "inbox")?.id ?? activeSpaces[0]?.id ?? asSpaceId("spc_inbox"),
    [activeSpaces],
  );

  useEffect(() => {
    if (!open) return;
    const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(Boolean);
    const nextUrl = prefill?.sourceUrl?.trim() ?? "";
    resetCaptureForm({ target: prefill?.target ?? (prefill?.sourceUrl ? "inbox" : "daily"), text: prefillParts.join("\n\n"), sourceUrl: nextUrl, tagsText: "", captureAsTodo: false, markForAde: false });
    setShowUrlField(Boolean(nextUrl));
    setShowTagsField(false);
    setIngestSpaceId(defaultInboxSpaceId);
    setUploadingImage(false);
    setIsDraggingImage(false);
    setIngestedResult(null);
  }, [open, prefill, defaultInboxSpaceId, resetCaptureForm]);

  const detectedUrl = useMemo(() => extractDetectedUrl(watchedSourceUrl, watchedText), [watchedSourceUrl, watchedText]);
  const detectedDomain = useMemo(() => {
    if (!detectedUrl) return null;
    try { return new URL(detectedUrl).hostname.replace(/^www\./i, ""); } catch { return null; }
  }, [detectedUrl]);

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    const textarea = textareaRef.current;
    const prev = getCaptureValues("text");
    if (!textarea) return void setCaptureValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const before = prev.slice(0, start);
    const prefix = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
    setCaptureValue("text", `${before}${prefix}${snippet}${prev.slice(end)}`, { shouldDirty: true, shouldValidate: true });
  }, [getCaptureValues, setCaptureValue]);

  const uploadImageFiles = useCallback(async (files: readonly File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setUploadingImage(true);
    try {
      const client = getInkadeClient();
      const links: string[] = [];
      for (const file of imageFiles) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const uploaded = await client.attachments.upload({ filename: file.name || `capture-${Date.now().toString(36)}.png`, mimeType: file.type || "image/png", data: bytes });
        links.push(`![${uploaded.attachment.filename}](${uploaded.downloadUrl})`);
      }
      if (links.length > 0) { insertMarkdownAtCursor(links.join("\n")); showSuccessToast(t("dialogs.imageUploaded")); }
    } catch (err) { showErrorToast(t("dialogs.imageUploadFailed"), err); } finally { setUploadingImage(false); }
  }, [insertMarkdownAtCursor, t]);

  const { ingestUrlMutation, submitMutation } = useQuickCaptureMutations({ defaultInboxSpaceId, ingestSpaceId, getValues: getCaptureValues, setIngestedResult, onClose });
  const handleCaptureSubmit = form.handleSubmit((values) => { if (!submitMutation.isPending && !uploadingImage) submitMutation.mutate(values); });

  return {
    form, watchedTarget, watchedSourceUrl, watchedTagsText, watchedCaptureAsTodo, watchedMarkForAde,
    activeSpaces, defaultInboxSpaceId, showUrlField, setShowUrlField, showTagsField, setShowTagsField,
    ingestSpaceId, setIngestSpaceId, uploadingImage, transcribingAudio, isDraggingImage, setIsDraggingImage,
    ingestedResult, setIngestedResult, detectedUrl, detectedDomain, audioInputRef, textareaRef,
    ingestUrlPending: ingestUrlMutation.isPending, submitPending: submitMutation.isPending,
    onIngestUrl: (url: string) => ingestUrlMutation.mutate(url),
    onTranscribeAudio: (file: File) => {
      setTranscribingAudio(true);
      void getInkadeClient().ingestAudio.transcribe({ file, filename: file.name, target: watchedTarget === "daily" ? "daily" : "clip", spaceId: defaultInboxSpaceId })
        .then((res) => { insertMarkdownAtCursor(res.text); showSuccessToast(t("ingestHub.audioSuccessToast")); void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }); })
        .catch((err) => showErrorToast(t("ingestHub.audioFailedToast"), err))
        .finally(() => setTranscribingAudio(false));
    },
    handleCaptureSubmit,
    handlePaste: (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files: File[] = [];
      for (const item of event.clipboardData?.items ?? []) if (item.kind === "file" && item.type.startsWith("image/")) { const f = item.getAsFile(); if (f) files.push(f); }
      if (files.length === 0) for (const f of event.clipboardData?.files ?? []) if (f.type.startsWith("image/")) files.push(f);
      if (files.length > 0) { event.preventDefault(); void uploadImageFiles(files); }
    },
    handleDrop: (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault(); setIsDraggingImage(false);
      const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (files.length > 0) void uploadImageFiles(files);
    },
    handleFormKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => {
      if (!isImeEvent(event.nativeEvent) && (event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void handleCaptureSubmit(); }
    },
  };
}
