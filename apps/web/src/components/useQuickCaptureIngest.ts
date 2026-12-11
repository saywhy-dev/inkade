import { asSpaceId, type Space } from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTemplates, useLocalFirstCreateDocument } from "@inkade/sdk/react";
import { useRouterState } from "@tanstack/react-router";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DrawerCaptureSubmission } from "../features/capture/quick-capture-core.ts";
import { resolveDefaultInboxSpaceId } from "../features/capture/quick-capture-core.ts";
import { resolveDefaultWritableSpaceId } from "../features/shell/new-doc-draft.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";
import { useQuickCaptureMutations } from "./useQuickCaptureMutations.ts";
import { buildQuickCaptureIngestApi } from "./quick-capture/quick-capture-ingest-api.ts";
import {
  CAPTURE_TARGET_BY_MODE,
  INITIAL_CAPTURE_UI,
  type QuickCaptureMode,
  type QuickCapturePrefill,
  type QuickCaptureTemplateOption,
  resolveRoutePresetMode,
} from "./quick-capture/quick-capture-types.ts";
import { useQuickCaptureCommit } from "./quick-capture/use-quick-capture-commit.ts";
import { useQuickCaptureComposer } from "./quick-capture/use-quick-capture-composer.ts";
import { useQuickCaptureDocumentCreate } from "./quick-capture/use-quick-capture-document-create.ts";
import { useQuickCaptureFormState } from "./quick-capture/use-quick-capture-form-state.ts";
import { useQuickCaptureTaskCreate } from "./quick-capture/use-quick-capture-task-create.ts";

export interface UseQuickCaptureIngestParams {
  readonly open: boolean;
  readonly spaces: readonly Space[];
  readonly prefill: QuickCapturePrefill | null;
  readonly onClose: () => void;
}

/**
 * Composition root for the unified creation composer. Each commit surface (task / document /
 * daily capture), the composer handle, the draft guards, and the flat drawer contract live in
 * their own cohesive module; this hook only wires them together.
 */
export function useQuickCaptureIngest({ open, spaces, prefill, onClose }: UseQuickCaptureIngestParams) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const routePresetMode = useMemo(() => resolveRoutePresetMode(pathname), [pathname]);
  const docsQuery = useActiveWorkspaceDocuments({ enabled: open });
  const templatesQuery = useInkadeTemplates(undefined, { enabled: open });
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const [ui, setUi] = useState(INITIAL_CAPTURE_UI);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const expandInFlightRef = useRef(false);

  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const defaultInboxSpaceId = useMemo(
    () => resolveDefaultInboxSpaceId(activeSpaces) ?? asSpaceId("spc_inbox"),
    [activeSpaces],
  );
  const defaultWritableSpaceId = useMemo(
    () => resolveDefaultWritableSpaceId(activeSpaces, null, prefill?.spaceId),
    [activeSpaces, prefill?.spaceId],
  );
  const composerTemplates = useMemo<QuickCaptureTemplateOption[]>(
    () => (templatesQuery.data ?? []).map((tpl) => ({
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      contentMarkdown: tpl.contentMarkdown,
    })),
    [templatesQuery.data],
  );
  const formState = useQuickCaptureFormState({
    open, prefill, defaultInboxSpaceId, defaultWritableSpaceId, setUi, routePresetMode,
  });
  const { form, getValues, setValue } = formState;

  const composer = useQuickCaptureComposer({
    t, getValues, setValue, composerRef, setUi, composerTemplates,
  });
  const { insertMarkdownAtCursor, readLiveMarkdown } = composer;

  const toSubmission = useCallback((): DrawerCaptureSubmission => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    return {
      target: CAPTURE_TARGET_BY_MODE[values.mode],
      spaceId: values.spaceId,
      text: liveMarkdown.trim() ? liveMarkdown : values.text,
      sourceUrl: values.sourceUrl,
      tagsText: values.tagsText,
      captureAsTodo: values.captureAsTodo,
      markForAde: values.markForAde,
    };
  }, [getValues, readLiveMarkdown]);

  const mutations = useQuickCaptureMutations({
    defaultInboxSpaceId, defaultWritableSpaceId, ingestSpaceId: ui.ingestSpaceId,
    getValues: toSubmission,
    onIngested: (res) => setUi((prev) => ({ ...prev, ingestedResult: res })),
    onAudioTranscribed: insertMarkdownAtCursor, onClose,
  });

  const confirmEmptyDraft = useCallback(() => {
    form.setError("text", { type: "required", message: t("dialogs.quickCaptureEmptyError") });
    inkadeNotifier.error(t("dialogs.quickCaptureFailed"), new Error(t("dialogs.quickCaptureEmptyError")));
  }, [form, t]);

  const consumeExpandInFlight = useCallback((): boolean => {
    const pending = expandInFlightRef.current;
    expandInFlightRef.current = false;
    return pending;
  }, []);

  const resetComposer = useCallback(() => {
    const values = getValues();
    composerRef.current?.setContent("");
    form.reset({ ...values, title: "", text: "", sourceUrl: "", templateId: "" });
    setUi((prev) => ({ ...prev, ingestedResult: null, showUrlField: false }));
    const isTitleMode = values.mode === "note" || values.mode === "task";
    if (isTitleMode) titleInputRef.current?.focus();
    else composerRef.current?.focus();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (isTitleMode) {
          if (titleInputRef.current?.isConnected) titleInputRef.current.focus();
        } else {
          composerRef.current?.focus();
        }
      });
    }
    inkadeNotifier.success(t("composer.createMoreDone"));
  }, [form, getValues, t]);

  const taskCreate = useQuickCaptureTaskCreate({
    t, getValues, readLiveMarkdown, defaultWritableSpaceId, flagEmptyDraft: confirmEmptyDraft,
    navigation, onClose, openDispatchAdeDialog,
  });
  const documentCreate = useQuickCaptureDocumentCreate({
    t, getValues, readLiveMarkdown, defaultInboxSpaceId, defaultWritableSpaceId,
    localFirstCreateDoc, navigation, onClose, openDispatchAdeDialog, expandInFlightRef,
  });
  const commit = useQuickCaptureCommit({
    form, getValues, readLiveMarkdown, toSubmission, mutations, navigation,
    resetComposer, confirmEmptyDraft, consumeExpandInFlight,
    taskPending: taskCreate.createTaskMutation.isPending,
    uploadingImage: ui.uploadingImage,
    runTaskCreate: taskCreate.runTaskCreate,
    createDocumentInline: documentCreate.createDocumentInline,
    handleExpandToFullDraft: documentCreate.handleExpandToFullDraft,
  });

  return buildQuickCaptureIngestApi({
    ui, setUi, formState, activeSpaces, defaultInboxSpaceId, defaultWritableSpaceId,
    composerDocs: docsQuery.activeDocs, composerTemplates, mutations, composer,
    taskCreate, documentCreate, commit, audioInputRef, titleInputRef, composerRef,
  });
}

export type QuickCaptureIngest = ReturnType<typeof useQuickCaptureIngest>;
export type { QuickCaptureMode, QuickCapturePrefill };
export { useQuickCaptureFormState } from "./quick-capture/use-quick-capture-form-state.ts";
