import { zodResolver } from "@hookform/resolvers/zod";
import {
  asSpaceId,
  buildOutlineBatchOpsFromMarkdown,
  type DocumentRecord,
  extractInlineTags,
  parseIndentedMarkdownToOutlineEntries,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeDocuments, useInkadeTemplates } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import {
  resolveDefaultWritableSpaceId,
  resolveNewDocWorkspaceScope,
  writeStoredNewDocDraft,
} from "../features/shell/new-doc-draft.ts";
import { isImeEvent } from "../lib/shortcuts.ts";
import { extractDetectedUrl } from "../features/shell/super-command-parser.ts";
import { getInkadeClient } from "../lib/api.ts";
import { showErrorToast, showSuccessToast } from "../lib/undo.ts";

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

const QUICK_CAPTURE_DRAFT_STORAGE_KEY = "inkade:quick-capture-draft:v1";

const QUICK_CAPTURE_DRAFT_SCHEMA = z
  .object({
    target: z.enum(["daily", "inbox", "space"]),
    spaceId: z.string(),
    text: z.string(),
    sourceUrl: z.string(),
    tagsText: z.string(),
    captureAsTodo: z.boolean(),
    markForAde: z.boolean(),
  })
  .partial();

type StoredQuickCaptureDraft = z.infer<typeof QUICK_CAPTURE_DRAFT_SCHEMA>;

function readQuickCaptureDraft(): StoredQuickCaptureDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(QUICK_CAPTURE_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = QUICK_CAPTURE_DRAFT_SCHEMA.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeQuickCaptureDraft(values: QuickCaptureFormValues): void {
  if (typeof window === "undefined") return;
  try {
    if (!values.text.trim() && !values.sourceUrl.trim() && !values.tagsText.trim()) {
      window.localStorage.removeItem(QUICK_CAPTURE_DRAFT_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(QUICK_CAPTURE_DRAFT_STORAGE_KEY, JSON.stringify(values));
  } catch {
    // ignore storage errors
  }
}

function clearQuickCaptureDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(QUICK_CAPTURE_DRAFT_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function parseTagsInput(raw: string): string[] {
  return raw.split(/[,\s]+/).map((tagItem) => tagItem.trim().replace(/^#/, "")).filter(Boolean);
}

async function submitQuickCaptureNote(
  values: QuickCaptureFormValues,
  defaultInboxSpaceId: SpaceId,
  defaultWritableSpaceId: SpaceId,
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
    const parsedEntries = parseIndentedMarkdownToOutlineEntries(trimmed);
    const isMultiLineStructured =
      parsedEntries.length > 1 ||
      (parsedEntries.length === 1 &&
        ((parsedEntries[0]?.children.length ?? 0) > 0 || trimmed.includes("\n")));

    let primaryNodeId = null as string | null;
    if (isMultiLineStructured) {
      const rawOps = buildOutlineBatchOpsFromMarkdown(trimmed, { tempIdPrefix: "qc_" });
      let patchedFirstRoot = false;
      const finalOps = rawOps.map((op) => {
        if (op.op !== "create" || op.parentNodeId !== null || patchedFirstRoot) {
          return op;
        }
        patchedFirstRoot = true;
        return {
          ...op,
          contentMarkdown: `${op.contentMarkdown}${urlSuffix}${tagSuffix}`,
          ...(isTodo && op.checked === undefined ? { checked: false } : {}),
        };
      });
      const res = await client.outlineNodes.batch({
        documentId: daily.document.id,
        operations: finalOps,
      });
      const firstCreate = finalOps.find((op) => op.op === "create");
      const firstTempId = firstCreate && firstCreate.op === "create" ? firstCreate.tempId : undefined;
      primaryNodeId = firstTempId ? (res.tempIdMap[firstTempId] ?? null) : null;
    } else {
      const node = await client.outlineNodes.create({
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: `${trimmed}${urlSuffix}${tagSuffix}`,
        checked: isTodo ? false : null,
      });
      primaryNodeId = node.id;
    }

    if (values.markForAde) {
      await client.threadBindings.upsert({
        documentId: daily.document.id,
        nodeId: primaryNodeId as Parameters<typeof client.threadBindings.upsert>[0]["nodeId"],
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

  const targetSpaceId =
    values.target === "space"
      ? (values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId)
      : defaultInboxSpaceId;
  const firstLine = trimmed.split("\n")[0]?.replace(/^#+\s*/, "").trim() || t("dialogs.defaultCaptureTitle");
  const title = firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
  const doc = await client.documents.create({
    spaceId: targetSpaceId,
    kind: values.target === "space" ? "article" : "clip",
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
  return { mode: values.target, isTodo: false };
}

function useQuickCaptureMutations(params: {
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly ingestSpaceId: SpaceId | "";
  readonly getValues: () => QuickCaptureFormValues;
  readonly setIngestedResult: (res: { readonly document: DocumentRecord; readonly mirroredImages: number } | null) => void;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  const ingestUrlMutation = useMutation({
    mutationFn: async (urlToIngest: string) => {
      const { text, tagsText, target, spaceId } = params.getValues();
      const tags = [...new Set([...extractInlineTags(text), ...parseTagsInput(tagsText)])];
      const fallbackSpaceId =
        target === "space" && spaceId.trim()
          ? asSpaceId(spaceId.trim())
          : params.ingestSpaceId || params.defaultInboxSpaceId;
      return getInkadeClient().clips.ingestUrl({
        url: urlToIngest,
        spaceId: fallbackSpaceId,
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
    mutationFn: (values: QuickCaptureFormValues) =>
      submitQuickCaptureNote(values, params.defaultInboxSpaceId, params.defaultWritableSpaceId, t),
    onSuccess: (res, values) => {
      clearQuickCaptureDraft();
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
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const docsQuery = useInkadeDocuments({ limit: 150 }, { enabled: open });
  const templatesQuery = useInkadeTemplates(undefined, { enabled: open });
  const [showUrlField, setShowUrlField] = useState(false);
  const [showTagsField, setShowTagsField] = useState(false);
  const [ingestSpaceId, setIngestSpaceId] = useState<SpaceId | "">("");
  const [uploadingImage, setUploadingImage] = useState(false);
  const [transcribingAudio, setTranscribingAudio] = useState(false);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [ingestedResult, setIngestedResult] = useState<{ readonly document: DocumentRecord; readonly mirroredImages: number } | null>(null);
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
    defaultValues: {
      target: "daily",
      spaceId: "",
      text: "",
      sourceUrl: "",
      tagsText: "",
      captureAsTodo: false,
      markForAde: false,
    },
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
  const defaultInboxSpaceId = useMemo(
    () => activeSpaces.find((s) => s.slug === "inbox")?.id ?? activeSpaces[0]?.id ?? asSpaceId("spc_inbox"),
    [activeSpaces],
  );
  const defaultWritableSpaceId = useMemo(
    () => resolveDefaultWritableSpaceId(activeSpaces, null, prefill?.spaceId),
    [activeSpaces, prefill?.spaceId],
  );
  const composerDocs = useMemo(
    () => (docsQuery.data ?? []).filter((d) => d.trashedAt === null),
    [docsQuery.data],
  );
  const composerTemplates = useMemo(
    () =>
      (templatesQuery.data ?? []).map((tpl) => ({
        id: tpl.id,
        name: tpl.name,
        description: tpl.description,
        contentMarkdown: tpl.contentMarkdown,
      })),
    [templatesQuery.data],
  );

  useEffect(() => {
    if (!open) return;
    const prefillParts = [prefill?.title?.trim(), prefill?.text?.trim()].filter(Boolean);
    const hasPrefill = Boolean(prefillParts.length > 0 || prefill?.sourceUrl?.trim() || prefill?.target);
    const restored = hasPrefill ? null : readQuickCaptureDraft();
    const nextUrl = prefill?.sourceUrl?.trim() ?? restored?.sourceUrl?.trim() ?? "";
    const nextTarget: QuickCaptureFormValues["target"] =
      prefill?.target ??
      (prefill?.sourceUrl ? "inbox" : restored?.target === "inbox" || restored?.target === "space" ? restored.target : "daily");
    const nextSpaceId = prefill?.spaceId ?? restored?.spaceId ?? defaultWritableSpaceId;
    resetCaptureForm({
      target: nextTarget,
      spaceId: nextSpaceId,
      text: prefillParts.length > 0 ? prefillParts.join("\n\n") : (restored?.text ?? ""),
      sourceUrl: nextUrl,
      tagsText: restored?.tagsText ?? "",
      captureAsTodo: restored?.captureAsTodo ?? false,
      markForAde: restored?.markForAde ?? false,
    });
    setShowUrlField(Boolean(nextUrl));
    setShowTagsField(Boolean(restored?.tagsText?.trim()));
    setIngestSpaceId(defaultInboxSpaceId);
    setUploadingImage(false);
    setIsDraggingImage(false);
    setIngestedResult(null);
  }, [open, prefill, defaultInboxSpaceId, defaultWritableSpaceId, resetCaptureForm]);

  useEffect(() => {
    if (!open) return;
    writeQuickCaptureDraft({
      target: watchedTarget,
      spaceId: watchedSpaceId,
      text: watchedText,
      sourceUrl: watchedSourceUrl,
      tagsText: watchedTagsText,
      captureAsTodo: watchedCaptureAsTodo,
      markForAde: watchedMarkForAde,
    });
  }, [
    open,
    watchedCaptureAsTodo,
    watchedMarkForAde,
    watchedSourceUrl,
    watchedSpaceId,
    watchedTagsText,
    watchedTarget,
    watchedText,
  ]);

  const detectedUrl = useMemo(() => extractDetectedUrl(watchedSourceUrl, watchedText), [watchedSourceUrl, watchedText]);
  const detectedDomain = useMemo(() => {
    if (!detectedUrl) return null;
    try { return new URL(detectedUrl).hostname.replace(/^www\./i, ""); } catch { return null; }
  }, [detectedUrl]);

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    if (composerRef.current) {
      composerRef.current.insertText(snippet);
      setCaptureValue("text", composerRef.current.flushMarkdown(), { shouldDirty: true, shouldValidate: true });
      return;
    }
    const prev = getCaptureValues("text");
    setCaptureValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
  }, [getCaptureValues, setCaptureValue]);

  const uploadSingleAttachment = useCallback(async (file: File) => {
    const client = getInkadeClient();
    const bytes = new Uint8Array(await file.arrayBuffer());
    return client.attachments.upload({
      filename: file.name || `capture-${Date.now().toString(36)}.png`,
      mimeType: file.type || "application/octet-stream",
      data: bytes,
    });
  }, []);

  const uploadImageFiles = useCallback(async (files: readonly File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setUploadingImage(true);
    try {
      const links: string[] = [];
      for (const file of imageFiles) {
        const uploaded = await uploadSingleAttachment(file);
        links.push(`![${uploaded.attachment.filename}](${uploaded.downloadUrl})`);
      }
      if (links.length > 0) { insertMarkdownAtCursor(links.join("\n")); showSuccessToast(t("dialogs.imageUploaded")); }
    } catch (err) { showErrorToast(t("dialogs.imageUploadFailed"), err); } finally { setUploadingImage(false); }
  }, [insertMarkdownAtCursor, t, uploadSingleAttachment]);

  const { ingestUrlMutation, submitMutation } = useQuickCaptureMutations({
    defaultInboxSpaceId,
    defaultWritableSpaceId,
    ingestSpaceId,
    getValues: getCaptureValues,
    setIngestedResult,
    onClose,
  });
  const handleCaptureSubmit = form.handleSubmit((values) => {
    const liveMarkdown = composerRef.current?.flushMarkdown();
    const nextValues = liveMarkdown !== undefined ? { ...values, text: liveMarkdown } : values;
    if (!submitMutation.isPending && !uploadingImage && nextValues.text.trim()) {
      submitMutation.mutate(nextValues);
    }
  });

  const handleExpandToFullDraft = useCallback(() => {
    const values = getCaptureValues();
    const liveMarkdown = composerRef.current?.flushMarkdown() ?? values.text;
    const targetSpaceId =
      values.target === "space" && values.spaceId.trim()
        ? asSpaceId(values.spaceId.trim())
        : values.target === "inbox"
          ? defaultInboxSpaceId
          : defaultWritableSpaceId;
    const inlineTags = extractInlineTags(liveMarkdown);
    const manualTags = parseTagsInput(values.tagsText);
    const mergedTags = [...new Set([...inlineTags, ...manualTags])];
    const urlNote = values.sourceUrl.trim() ? `\n\n${values.sourceUrl.trim()}` : "";
    const contentMarkdown = `${liveMarkdown.trim()}${urlNote}`.trim();
    const draftKey = `qc_${Date.now().toString(36)}`;
    const client = getInkadeClient();
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    writeStoredNewDocDraft(scope, {
      draftKey,
      kind: "article",
      spaceId: targetSpaceId,
      title: "",
      contentMarkdown,
      tags: mergedTags,
      properties: null,
      updatedAt: new Date().toISOString(),
    });
    clearQuickCaptureDraft();
    onClose();
    navigation.openNewDocument?.({
      draftKey,
      spaceId: targetSpaceId,
      kind: "article",
    });
  }, [defaultInboxSpaceId, defaultWritableSpaceId, getCaptureValues, navigation, onClose]);

  const handleComposerUploadFile = useCallback(
    async (file: File) => {
      setUploadingImage(true);
      try {
        const uploaded = await uploadSingleAttachment(file);
        return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename };
      } finally {
        setUploadingImage(false);
      }
    },
    [uploadSingleAttachment],
  );

  const handleComposerIngestUrl = useCallback(
    async (url: string) => {
      const res = await ingestUrlMutation.mutateAsync(url);
      return { title: res.document.title, docId: res.document.id };
    },
    [ingestUrlMutation],
  );

  const handleComposerFetchUrlTitle = useCallback(async (url: string) => {
    try {
      const lookup = await getInkadeClient().clips.lookup(url);
      if (lookup.found && lookup.document?.title) {
        return { title: lookup.document.title };
      }
      return null;
    } catch {
      return null;
    }
  }, []);

  return {
    form, watchedTarget, watchedSpaceId, watchedText, watchedSourceUrl, watchedTagsText,
    watchedCaptureAsTodo, watchedMarkForAde,
    activeSpaces, defaultInboxSpaceId, defaultWritableSpaceId,
    composerDocs, composerTemplates,
    showUrlField, setShowUrlField, showTagsField, setShowTagsField,
    ingestSpaceId, setIngestSpaceId, uploadingImage, transcribingAudio, isDraggingImage, setIsDraggingImage,
    ingestedResult, setIngestedResult, detectedUrl, detectedDomain, audioInputRef, composerRef,
    ingestUrlPending: ingestUrlMutation.isPending, submitPending: submitMutation.isPending,
    onIngestUrl: (url: string) => ingestUrlMutation.mutate(url),
    handleComposerUploadFile,
    handleComposerIngestUrl,
    handleComposerFetchUrlTitle,
    handleExpandToFullDraft,
    onTranscribeAudio: (file: File) => {
      setTranscribingAudio(true);
      void getInkadeClient().ingestAudio.transcribe({ file, filename: file.name, target: watchedTarget === "daily" ? "daily" : "clip", spaceId: defaultInboxSpaceId })
        .then((res) => { insertMarkdownAtCursor(res.text); showSuccessToast(t("ingestHub.audioSuccessToast")); void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }); })
        .catch((err) => showErrorToast(t("ingestHub.audioFailedToast"), err))
        .finally(() => setTranscribingAudio(false));
    },
    handleCaptureSubmit,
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
