import {
  asSpaceId,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  TASK_PRIORITIES,
  type Space,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import type { TagChipsInputHandle } from "@inkade/ui";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeDocuments,
  useInkadeProjects,
  useInkadeTemplates,
  useLocalFirstCreateDocument,
} from "@inkade/client-runtime";
import { useRouterState } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type DrawerCaptureSubmission,
  extractUrlHostname,
  lookupCaptureUrlTitle,
  resolveDefaultInboxSpaceId,
} from "../features/capture/quick-capture-core.ts";
import { hasQuickCaptureDraftText } from "../features/capture/quick-capture-storage.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { getActiveWorkspaceId } from "../lib/api.ts";
import { resolveDefaultWritableSpaceId } from "../features/shell/new-doc-draft.ts";
import { extractDetectedUrl } from "../features/shell/super-command-parser.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { isImeEvent } from "../lib/shortcuts.ts";
import { useQuickCaptureMutations } from "./useQuickCaptureMutations.ts";
import {
  type CaptureUiState,
  INITIAL_CAPTURE_UI,
  normalizeCaptureDestination,
  type PendingCaptureSwitch,
  type QuickCaptureContextValue,
  type QuickCaptureDestination,
  type QuickCaptureFormValues,
  type QuickCaptureIntent,
  type QuickCapturePrefill,
  type QuickCaptureTemplateOption,
  resolveRouteCapturePreset,
  resolveRouteTargetDailyDate,
} from "./quick-capture/quick-capture-types.ts";
import { useQuickCaptureAttachments } from "./quick-capture/use-quick-capture-attachments.ts";
import { useQuickCaptureCommit } from "./quick-capture/use-quick-capture-commit.ts";
import { useQuickCaptureFormState } from "./quick-capture/use-quick-capture-form-state.ts";

export interface UseQuickCaptureIngestParams {
  readonly open: boolean;
  readonly spaces: readonly Space[];
  readonly prefill: QuickCapturePrefill | null;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly createMore: boolean;
  readonly onToggleCreateMore: (next: boolean) => void;
  readonly onClose: () => void;
}

const BOUNDED_COMPOSER_DOCS_LIMIT = 30;

function assembleQuickCaptureContext(params: {
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly formState: ReturnType<typeof useQuickCaptureFormState>;
  readonly ui: CaptureUiState;
  readonly setUi: React.Dispatch<React.SetStateAction<CaptureUiState>>;
  readonly activeSpaces: readonly Space[];
  readonly activeProjects: ReturnType<typeof useInkadeProjects>["data"] extends infer T ? NonNullable<T> : never;
  readonly defaultInboxSpaceId: NonNullable<ReturnType<typeof resolveDefaultInboxSpaceId>>;
  readonly defaultWritableSpaceId: ReturnType<typeof resolveDefaultWritableSpaceId>;
  readonly composerDocs: NonNullable<ReturnType<typeof useInkadeDocuments>["data"]>;
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
  readonly discardDraft: () => void;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly createMore: boolean;
  readonly onToggleCreateMore: (next: boolean) => void;
  readonly attachments: ReturnType<typeof useQuickCaptureAttachments>;
  readonly mutations: ReturnType<typeof useQuickCaptureMutations>;
  readonly commit: ReturnType<typeof useQuickCaptureCommit>;
  readonly selectIntent: (intent: QuickCaptureIntent) => void;
  readonly selectDestination: (destination: QuickCaptureDestination) => void;
  readonly confirmCaptureSwitch: () => void;
  readonly cancelCaptureSwitch: () => void;
  readonly targetDailyDate: string;
  readonly pendingCaptureSwitch: PendingCaptureSwitch | null;
  readonly handleFormKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => void;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly attachInputRef: React.RefObject<HTMLInputElement | null>;
  readonly tagsInputRef: React.RefObject<TagChipsInputHandle | null>;
}): QuickCaptureContextValue {
  const { formState, ui, setUi, attachments, mutations, commit } = params;
  const values: QuickCaptureFormValues = formState.watchedValues;
  const effectiveDestination = normalizeCaptureDestination(values.intent, values.destination);
  const detectedUrl = extractDetectedUrl(values.sourceUrl, values.text);
  const hasDraftContent = hasQuickCaptureDraftText(values) || attachments.items.length > 0;

  return {
    draft: {
      form: formState.form,
      intent: values.intent,
      destination: effectiveDestination,
      target: effectiveDestination,
      spaceId: values.spaceId,
      projectId: values.projectId,
      title: values.title,
      text: values.text,
      sourceUrl: values.sourceUrl,
      tagsText: values.tagsText,
      captureAsTodo: values.captureAsTodo,
      markForAde: values.markForAde,
      priority: values.priority,
      statusId: values.statusId,
      scheduledDate: values.scheduledDate,
      scheduledSlot: values.scheduledSlot,
      docKind: values.docKind,
      templateId: values.templateId,
      activeSpaces: params.activeSpaces,
      activeProjects: params.activeProjects,
      defaultInboxSpaceId: params.defaultInboxSpaceId,
      defaultWritableSpaceId: params.defaultWritableSpaceId,
      composerDocs: params.composerDocs,
      composerTemplates: params.composerTemplates,
      showUrlField: ui.showUrlField,
      showTagsField: ui.showTagsField,
      ingestSpaceId: ui.ingestSpaceId,
      ingestedResult: ui.ingestedResult,
      detectedUrl,
      detectedDomain: extractUrlHostname(detectedUrl),
      hasDraftContent,
      isDraggingFiles: ui.isDraggingFiles,
      targetDailyDate: params.targetDailyDate,
      pendingCaptureSwitch: params.pendingCaptureSwitch,
      taskDismissedTokenIds: ui.taskDismissedTokenIds,
      expanded: params.expanded,
      createMore: params.createMore,
      createdFeedback: commit.createdFeedback,
      submitPending: mutations.submitPending || commit.taskPending,
      ingestUrlPending: mutations.ingestUrlMutation.isPending,
    },
    attachments: {
      items: attachments.items,
      uploading: attachments.uploading,
      singlePdfCandidate: attachments.singlePdfCandidate,
      importingPdf: attachments.importingPdf,
      pendingBindRecovery: attachments.pendingBindRecovery,
      rebindingAttachments: attachments.rebindingAttachments,
    },
    actions: {
      setShowUrlField: (val) => setUi((p) => ({ ...p, showUrlField: typeof val === "function" ? val(p.showUrlField) : val })),
      setShowTagsField: (val) => setUi((p) => ({ ...p, showTagsField: typeof val === "function" ? val(p.showTagsField) : val })),
      setIngestSpaceId: (ingestSpaceId) => setUi((p) => ({ ...p, ingestSpaceId })),
      setIngestedResult: (ingestedResult) => setUi((p) => ({ ...p, ingestedResult })),
      setIsDraggingFiles: (isDraggingFiles) => setUi((p) => ({ ...p, isDraggingFiles })),
      setTaskTokenDismissed: (tokenId, dismissed) =>
        setUi((p) => ({
          ...p,
          taskDismissedTokenIds: dismissed
            ? p.taskDismissedTokenIds.includes(tokenId)
              ? p.taskDismissedTokenIds
              : [...p.taskDismissedTokenIds, tokenId]
            : p.taskDismissedTokenIds.filter((entry) => entry !== tokenId),
        })),
      selectIntent: params.selectIntent,
      selectDestination: params.selectDestination,
      confirmCaptureSwitch: params.confirmCaptureSwitch,
      cancelCaptureSwitch: params.cancelCaptureSwitch,
      toggleExpanded: params.onToggleExpanded,
      toggleCreateMore: params.onToggleCreateMore,
      applyTemplate: commit.applyTemplate,
      uploadFiles: attachments.uploadFiles,
      removeAttachment: attachments.removeAttachment,
      insertAttachmentInline: attachments.insertAttachmentInline,
      importSinglePdfAsStudy: attachments.importSinglePdfAsStudy,
      retryAttachmentBind: attachments.retryAttachmentBind,
      clearAttachments: attachments.clearAttachments,
      discardDraft: params.discardDraft,
      handleComposerUploadFile: attachments.handleComposerUploadFile,
      handleComposerIngestUrl: async (url) => {
        const res = await mutations.ingestUrlMutation.mutateAsync(url);
        return { title: res.document.title, docId: res.document.id };
      },
      handleComposerFetchUrlTitle: (url) => lookupCaptureUrlTitle(params.client, url),
      onIngestUrl: (url) => mutations.ingestUrlMutation.mutate(url),
      handleCreateIntent: commit.handleCreateIntent,
      handleCaptureSubmit: commit.handleCaptureSubmit,
      handleExpandToFullDraft: commit.handleExpandToFullDraft,
      resetAfterCreate: commit.resetAfterCreate,
      consumeExpandInFlight: commit.consumeExpandInFlight,
      handleFormKeyDown: params.handleFormKeyDown,
      titleInputRef: params.titleInputRef,
      composerRef: params.composerRef,
      attachInputRef: params.attachInputRef,
      tagsInputRef: params.tagsInputRef,
    },
  };
}

function useComposerCatalogs(open: boolean, spaces: readonly Space[], prefill: QuickCapturePrefill | null) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const routePreset = useMemo(() => resolveRouteCapturePreset(pathname), [pathname]);
  const targetDailyDate = useMemo(() => resolveRouteTargetDailyDate(pathname), [pathname]);
  const docsQuery = useInkadeDocuments({ limit: BOUNDED_COMPOSER_DOCS_LIMIT }, { enabled: open });
  const projectsQuery = useInkadeProjects({}, { enabled: open });
  const templatesQuery = useInkadeTemplates(undefined, { enabled: open });
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const activeProjects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.archivedAt === null),
    [projectsQuery.data],
  );
  const composerDocs = useMemo(() => (docsQuery.data ?? []).filter((doc) => doc.trashedAt === null), [docsQuery.data]);
  const defaultInboxSpaceId = useMemo(() => resolveDefaultInboxSpaceId(activeSpaces) ?? asSpaceId("spc_inbox"), [activeSpaces]);
  const defaultWritableSpaceId = useMemo(
    () => resolveDefaultWritableSpaceId(activeSpaces, null, prefill?.spaceId ?? routePreset.spaceId),
    [activeSpaces, prefill?.spaceId, routePreset.spaceId],
  );
  const composerTemplates = useMemo<QuickCaptureTemplateOption[]>(
    () => (templatesQuery.data ?? []).map((tpl) => ({ id: tpl.id, name: tpl.name, description: tpl.description, contentMarkdown: tpl.contentMarkdown })),
    [templatesQuery.data],
  );
  return { routePreset, targetDailyDate, activeSpaces, activeProjects, composerDocs, defaultInboxSpaceId, defaultWritableSpaceId, composerTemplates };
}

/**
 * Composition root for the unified creation composer. Projects state into the 3-slice
 * `QuickCaptureContextValue` (`draft`, `attachments`, `actions`) while keeping workspace
 * document querying bounded (`limit: 30`) so opening QuickCapture stays instant at scale.
 */
export function useQuickCaptureIngest({
  open,
  spaces,
  prefill,
  expanded,
  onToggleExpanded,
  createMore,
  onToggleCreateMore,
  onClose,
}: UseQuickCaptureIngestParams): QuickCaptureContextValue {
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const catalogs = useComposerCatalogs(open, spaces, prefill);

  const [ui, setUi] = useState(INITIAL_CAPTURE_UI);
  const [pendingCaptureSwitch, setPendingCaptureSwitch] = useState<PendingCaptureSwitch | null>(null);
  const lastNoteDestinationRef = useRef<QuickCaptureDestination>(
    catalogs.routePreset.intent === QUICK_CAPTURE_INTENTS.byKey.Note ? catalogs.routePreset.destination : "space",
  );
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const tagsInputRef = useRef<TagChipsInputHandle | null>(null);
  const expandInFlightRef = useRef(false);
  const prefillHydrateCleanupRef = useRef<(() => void) | null>(null);

  const activeWorkspaceId = getActiveWorkspaceId() ?? catalogs.activeSpaces[0]?.workspaceId ?? null;
  const formState = useQuickCaptureFormState({
    open,
    prefill,
    defaultInboxSpaceId: catalogs.defaultInboxSpaceId,
    defaultWritableSpaceId: catalogs.defaultWritableSpaceId,
    setUi,
    routePreset: catalogs.routePreset,
    workspaceId: activeWorkspaceId,
    onPrefillHydrate: () => prefillHydrateCleanupRef.current?.(),
  });
  const { form, getValues, setValue, clearDraftAfterCommit, suppressDraftForValues } = formState;

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    if (composerRef.current) {
      composerRef.current.insertText(snippet);
      setValue("text", composerRef.current.flushMarkdown(), { shouldDirty: true, shouldValidate: true });
      return;
    }
    const prev = getValues("text");
    setValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
  }, [getValues, setValue]);

  const attachments = useQuickCaptureAttachments({
    getValues, insertMarkdownAtCursor, defaultInboxSpaceId: catalogs.defaultInboxSpaceId,
    defaultWritableSpaceId: catalogs.defaultWritableSpaceId, expandInFlightRef, navigation,
    clearDraft: clearDraftAfterCommit, onClose,
  });

  const { clearAttachments } = attachments;
  const discardDraft = useCallback(() => {
    formState.discardDraft();
    composerRef.current?.setContent("");
    clearAttachments();
    setPendingCaptureSwitch(null);
  }, [clearAttachments, composerRef, formState]);
  useLayoutEffect(() => {
    prefillHydrateCleanupRef.current = () => {
      clearAttachments();
      setPendingCaptureSwitch(null);
    };
  }, [clearAttachments]);

  useEffect(() => {
    if (!open) {
      setPendingCaptureSwitch(null);
      lastNoteDestinationRef.current =
        catalogs.routePreset.intent === QUICK_CAPTURE_INTENTS.byKey.Note ? catalogs.routePreset.destination : "space";
    }
  }, [catalogs.routePreset.destination, catalogs.routePreset.intent, open]);

  const flushPendingTags = useCallback(() => {
    tagsInputRef.current?.flushPending();
  }, []);

  const toSubmission = useCallback((liveMarkdown?: string): DrawerCaptureSubmission => {
    const flushedTags = tagsInputRef.current?.flushPending();
    const values = getValues();
    const resolvedMarkdown = liveMarkdown ?? composerRef.current?.flushMarkdown() ?? values.text;
    const resolvedTagsText = flushedTags && flushedTags.length > 0 ? flushedTags.join(", ") : values.tagsText;
    return {
      target: normalizeCaptureDestination(values.intent, values.destination),
      spaceId: values.spaceId, docKind: values.docKind, title: values.title,
      text: resolvedMarkdown.trim() ? resolvedMarkdown : values.text, sourceUrl: values.sourceUrl,
      tagsText: resolvedTagsText, captureAsTodo: values.captureAsTodo, markForAde: values.markForAde,
    };
  }, [getValues]);

  const mutations = useQuickCaptureMutations({
    defaultInboxSpaceId: catalogs.defaultInboxSpaceId, defaultWritableSpaceId: catalogs.defaultWritableSpaceId,
    spaces: catalogs.activeSpaces,
    targetDailyDate: catalogs.targetDailyDate,
    navigation,
    ingestSpaceId: ui.ingestSpaceId, getValues: () => toSubmission(),
    getReadyAttachments: attachments.getReadyAttachments,
    bindAttachments: attachments.bindReadyAttachments,
    clearAttachments: attachments.clearAttachments,
    clearDraft: clearDraftAfterCommit,
    hasPendingAttachmentRecovery: () => attachments.pendingBindRecovery !== null,
    onIngested: (res) => setUi((prev) => ({ ...prev, ingestedResult: res })), onClose,
  });

  const resetUiAfterCreate = useCallback(() => {
    setPendingCaptureSwitch(null);
    setUi((prev) => ({ ...prev, ingestedResult: null, showUrlField: false, taskDismissedTokenIds: [] }));
  }, []);

  const commit = useQuickCaptureCommit({
    form, getValues, setValue, composerRef, titleInputRef, composerTemplates: catalogs.composerTemplates,
    spaces: catalogs.activeSpaces, activeProjects: catalogs.activeProjects,
    targetDailyDate: catalogs.targetDailyDate, isOffline: mutations.isOffline,
    defaultInboxSpaceId: catalogs.defaultInboxSpaceId, defaultWritableSpaceId: catalogs.defaultWritableSpaceId,
    localFirstCreateDoc, navigation, openDispatchAdeDialog, expandInFlightRef, onResetUiAfterCreate: resetUiAfterCreate,
    onClose, getReadyAttachments: attachments.getReadyAttachments, bindReadyAttachments: attachments.bindReadyAttachments,
    hasPendingAttachmentRecovery: () => attachments.pendingBindRecovery !== null,
    clearAttachments: attachments.clearAttachments,
    clearDraftAfterCommit,
    suppressDraftForValues,
    attachmentsUploading: attachments.uploading,
    importingPdf: attachments.importingPdf, submitPending: mutations.submitPending, submitCapture: mutations.submitCapture, toSubmission,
    flushPendingTags,
    getDismissedTaskTokenIds: () => ui.taskDismissedTokenIds,
  });

  const requestCaptureSwitch = useCallback(
    (nextIntent: QuickCaptureIntent, nextDestination: QuickCaptureDestination) => {
      const current = getValues();
      const resolvedNextDest = normalizeCaptureDestination(nextIntent, nextDestination);
      const currentDest = normalizeCaptureDestination(current.intent, current.destination);
      if (current.intent === nextIntent && currentDest === resolvedNextDest) {
        setPendingCaptureSwitch(null);
        return;
      }
      if (attachments.items.length > 0 && nextIntent === QUICK_CAPTURE_INTENTS.byKey.Note && resolvedNextDest === QUICK_CAPTURE_DESTINATIONS.byKey.Daily) {
        setPendingCaptureSwitch({ nextIntent, nextDestination: resolvedNextDest, reason: "attachments" });
        return;
      }
      const leavingDailyTodo =
        current.intent === QUICK_CAPTURE_INTENTS.byKey.Note &&
        currentDest === QUICK_CAPTURE_DESTINATIONS.byKey.Daily &&
        current.captureAsTodo &&
        !(nextIntent === QUICK_CAPTURE_INTENTS.byKey.Note && resolvedNextDest === QUICK_CAPTURE_DESTINATIONS.byKey.Daily);
      if (leavingDailyTodo) {
        setPendingCaptureSwitch({ nextIntent, nextDestination: resolvedNextDest, reason: "dailyTodo" });
        return;
      }
      const hasTaskOnlyFields =
        current.intent === QUICK_CAPTURE_INTENTS.byKey.Task &&
        nextIntent !== QUICK_CAPTURE_INTENTS.byKey.Task &&
        Boolean(
          current.projectId.trim() ||
            current.scheduledDate.trim() ||
            current.priority !== TASK_PRIORITIES.byKey.None ||
            current.statusId.trim(),
        );
      if (hasTaskOnlyFields) {
        setPendingCaptureSwitch({ nextIntent, nextDestination: resolvedNextDest, reason: "fields" });
        return;
      }
      setPendingCaptureSwitch(null);
      if (nextIntent === QUICK_CAPTURE_INTENTS.byKey.Note) lastNoteDestinationRef.current = resolvedNextDest;
      form.setValue("intent", nextIntent, { shouldDirty: true });
      form.setValue("destination", resolvedNextDest, { shouldDirty: true });
    },
    [attachments.items.length, form, getValues],
  );
  const selectIntent = useCallback(
    (nextIntent: QuickCaptureIntent) => {
      const current = getValues();
      if (current.intent === QUICK_CAPTURE_INTENTS.byKey.Note && nextIntent === QUICK_CAPTURE_INTENTS.byKey.Task) {
        lastNoteDestinationRef.current = current.destination;
      }
      const nextDestination =
        nextIntent === QUICK_CAPTURE_INTENTS.byKey.Task ? "space" : lastNoteDestinationRef.current;
      requestCaptureSwitch(nextIntent, nextDestination);
    },
    [getValues, requestCaptureSwitch],
  );
  const selectDestination = useCallback(
    (nextDestination: QuickCaptureDestination) => {
      requestCaptureSwitch("note", nextDestination);
    },
    [requestCaptureSwitch],
  );
  const confirmCaptureSwitch = useCallback(() => {
    if (!pendingCaptureSwitch) return;
    if (pendingCaptureSwitch.nextIntent === QUICK_CAPTURE_INTENTS.byKey.Note) {
      lastNoteDestinationRef.current = pendingCaptureSwitch.nextDestination;
    }
    form.setValue("intent", pendingCaptureSwitch.nextIntent, { shouldDirty: true });
    form.setValue("destination", pendingCaptureSwitch.nextDestination, { shouldDirty: true });
    setPendingCaptureSwitch(null);
  }, [form, pendingCaptureSwitch]);
  const cancelCaptureSwitch = useCallback(() => {
    setPendingCaptureSwitch(null);
  }, []);
  const handleFormKeyDown = useCallback((event: React.KeyboardEvent<HTMLFormElement>) => {
    if (!isImeEvent(event.nativeEvent) && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void commit.handleCreateIntent("create");
    }
  }, [commit]);

  return useMemo<QuickCaptureContextValue>(
    () =>
      assembleQuickCaptureContext({
        client, formState, ui, setUi, ...catalogs, expanded, onToggleExpanded, createMore, onToggleCreateMore,
        attachments, mutations, commit, selectIntent, selectDestination, confirmCaptureSwitch, cancelCaptureSwitch, discardDraft,
        targetDailyDate: catalogs.targetDailyDate, pendingCaptureSwitch,
        handleFormKeyDown, titleInputRef, composerRef, attachInputRef, tagsInputRef,
      }),
    [attachments, cancelCaptureSwitch, catalogs, client, commit, confirmCaptureSwitch, createMore, discardDraft, expanded, formState, handleFormKeyDown, mutations, onToggleCreateMore, onToggleExpanded, pendingCaptureSwitch, selectDestination, selectIntent, ui],
  );
}

export type { QuickCapturePrefill };
export { useQuickCaptureFormState } from "./quick-capture/use-quick-capture-form-state.ts";
