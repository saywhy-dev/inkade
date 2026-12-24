import {
  clearQuickCaptureDraft,
  hasQuickCaptureDraftText,
  readQuickCaptureDraft,
  writeQuickCaptureDraft,
} from "../../features/capture/quick-capture-storage.ts";
import {
  DOCUMENT_KINDS,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  TASK_PRIORITIES,
  TASK_SCHEDULE_SLOTS,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { getActiveWorkspaceId } from "../../lib/api.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useDebounceCallback } from "usehooks-ts";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  type CaptureUiState,
  INITIAL_CAPTURE_UI,
  QUICK_CAPTURE_DRAFT_DEBOUNCE_MS,
  type QuickCaptureFormValues,
  type QuickCapturePrefill,
  resolveInitialQuickCaptureDraft,
  type RouteCapturePreset,
  toStoredDraft,
} from "./quick-capture-types.ts";

export interface UseQuickCaptureFormStateOptions {
  readonly open: boolean;
  readonly prefill: QuickCapturePrefill | null;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly setUi: React.Dispatch<React.SetStateAction<CaptureUiState>>;
  readonly routePreset?: RouteCapturePreset | undefined;
  readonly workspaceId?: WorkspaceId | string | null | undefined;
  readonly onPrefillHydrate?: (() => void) | undefined;
}

function hasPrefillContent(prefill: QuickCapturePrefill | null): boolean {
  return Boolean(
    prefill?.title?.trim() ||
      prefill?.text?.trim() ||
      prefill?.sourceUrl?.trim() ||
      prefill?.showUrlField ||
      prefill?.intent ||
      prefill?.destination ||
      prefill?.projectId ||
      prefill?.linkedDocumentId ||
      prefill?.dailyTaskMode ||
      prefill?.unscheduled ||
      prefill?.priority ||
      prefill?.statusId ||
      prefill?.scheduledDate ||
      prefill?.scheduledSlot,
  );
}

function getPrefillSignature(prefill: QuickCapturePrefill | null): string {
  if (!hasPrefillContent(prefill) || !prefill) return "";
  return JSON.stringify([
    prefill.intent ?? "",
    prefill.destination ?? "",
    prefill.spaceId ?? "",
    prefill.projectId ?? "",
    prefill.linkedDocumentId !== undefined ? prefill.linkedDocumentId : "",
    prefill.dailyTaskMode ? "1" : "0",
    prefill.unscheduled ? "1" : "0",
    prefill.title ?? "",
    prefill.text ?? "",
    prefill.sourceUrl ?? "",
    prefill.showUrlField ? "1" : "0",
    prefill.scheduledDate ?? "",
    prefill.scheduledSlot ?? "",
    prefill.priority ?? "",
    prefill.statusId ?? "",
  ]);
}

function buildQuickCaptureSchema(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  return z.object({
    intent: z.enum(QUICK_CAPTURE_INTENTS.values),
    destination: z.enum(QUICK_CAPTURE_DESTINATIONS.values),
    spaceId: z.string(),
    projectId: z.string(),
    linkedDocumentId: z.string(),
    dailyTaskMode: z.boolean(),
    unscheduled: z.boolean(),
    title: z.string(),
    text: z.string(),
    sourceUrl: z.string().refine((val) => !val.trim() || z.url().safeParse(val.trim()).success, { message: t("validation.urlInvalid") }),
    tagsText: z.string(),
    captureAsTodo: z.boolean(),
    markForAde: z.boolean(),
    priority: z.enum(TASK_PRIORITIES.values),
    statusId: z.string(),
    scheduledDate: z.string(),
    scheduledSlot: z.enum([...TASK_SCHEDULE_SLOTS.values, ""]),
    docKind: z.enum([DOCUMENT_KINDS.byKey.Article, DOCUMENT_KINDS.byKey.Outline]),
    templateId: z.string(),
  });
}

const DEFAULT_ROUTE_PRESET: RouteCapturePreset = {
  intent: QUICK_CAPTURE_INTENTS.byKey.Note,
  destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox,
};

export function useQuickCaptureFormState({
  open,
  prefill,
  defaultInboxSpaceId,
  defaultWritableSpaceId,
  setUi,
  routePreset = DEFAULT_ROUTE_PRESET,
  workspaceId,
  onPrefillHydrate,
}: UseQuickCaptureFormStateOptions) {
  const effectiveWorkspaceId = workspaceId !== undefined ? workspaceId : getActiveWorkspaceId();
  const { t } = useInkadeTranslation();
  const schema = useMemo(() => buildQuickCaptureSchema(t), [t]);
  const form = useForm<QuickCaptureFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      intent: routePreset.intent,
      destination: routePreset.destination,
      spaceId: routePreset.spaceId ?? "",
      projectId: "", linkedDocumentId: "", dailyTaskMode: false, unscheduled: false,
      title: "", text: "", sourceUrl: "", tagsText: "",
      captureAsTodo: false, markForAde: false, priority: TASK_PRIORITIES.byKey.None, statusId: "", scheduledDate: "", scheduledSlot: "",
      docKind: "article", templateId: "",
    },
  });
  const { reset, setValue, getValues } = form;
  const watched = useWatch({ control: form.control });
  const watchedIntent = watched.intent ?? "note";
  const watchedDestination = watched.destination ?? "inbox";
  const watchedSpaceId = watched.spaceId ?? "";
  const watchedProjectId = watched.projectId ?? "";
  const watchedLinkedDocumentId = watched.linkedDocumentId || "";
  const watchedDailyTaskMode = watched.dailyTaskMode === true;
  const watchedUnscheduled = watched.unscheduled === true;
  const watchedTitle = watched.title ?? "";
  const watchedText = watched.text ?? "";
  const watchedSourceUrl = watched.sourceUrl ?? "";
  const watchedTagsText = watched.tagsText ?? "";
  const watchedCaptureAsTodo = watched.captureAsTodo ?? false;
  const watchedMarkForAde = watched.markForAde ?? false;
  const watchedPriority = watched.priority ?? "none";
  const watchedStatusId = watched.statusId ?? "";
  const watchedScheduledDate = watched.scheduledDate ?? "";
  const watchedScheduledSlot = watched.scheduledSlot ?? "";
  const watchedDocKind = watched.docKind ?? "article";
  const watchedTemplateId = watched.templateId ?? "";

  const watchedValues = useMemo<QuickCaptureFormValues>(
    () => ({
      intent: watchedIntent,
      destination: watchedDestination,
      spaceId: watchedSpaceId,
      projectId: watchedProjectId,
      linkedDocumentId: watchedLinkedDocumentId,
      dailyTaskMode: watchedDailyTaskMode,
      unscheduled: watchedUnscheduled,
      title: watchedTitle,
      text: watchedText,
      sourceUrl: watchedSourceUrl,
      tagsText: watchedTagsText,
      captureAsTodo: watchedCaptureAsTodo,
      markForAde: watchedMarkForAde,
      priority: watchedPriority,
      statusId: watchedStatusId,
      scheduledDate: watchedScheduledDate,
      scheduledSlot: watchedScheduledSlot,
      docKind: watchedDocKind,
      templateId: watchedTemplateId,
    }),
    [
      watchedCaptureAsTodo, watchedDailyTaskMode, watchedDestination, watchedDocKind, watchedIntent,
      watchedLinkedDocumentId, watchedMarkForAde, watchedPriority, watchedProjectId,
      watchedScheduledDate, watchedScheduledSlot, watchedSourceUrl, watchedSpaceId,
      watchedStatusId, watchedTagsText, watchedTemplateId, watchedText, watchedTitle,
      watchedUnscheduled,
    ],
  );

  const routePresetRef = useRef(routePreset);
  const prefillHydrateRef = useRef(onPrefillHydrate);
  useLayoutEffect(() => {
    routePresetRef.current = routePreset;
    prefillHydrateRef.current = onPrefillHydrate;
  }, [onPrefillHydrate, routePreset]);

  const wasOpenRef = useRef(false);
  const lastPrefillSigRef = useRef("");
  const prevDefaultWritableRef = useRef<SpaceId>(defaultWritableSpaceId);
  const prevDefaultInboxRef = useRef<SpaceId>(defaultInboxSpaceId);
  const prevWorkspaceIdRef = useRef<WorkspaceId | string | null>(effectiveWorkspaceId);
  const suppressedValuesSigRef = useRef<string | null>(null);
  const prefillSignature = getPrefillSignature(prefill);
  const persistDraft = useCallback(
    (values: QuickCaptureFormValues): void => {
      const sig = JSON.stringify(toStoredDraft(values));
      if (suppressedValuesSigRef.current !== null && sig === suppressedValuesSigRef.current) {
        return;
      }
      suppressedValuesSigRef.current = null;
      writeQuickCaptureDraft(toStoredDraft(values), effectiveWorkspaceId);
    },
    [effectiveWorkspaceId],
  );
  const persistDraftDebounced = useDebounceCallback(persistDraft, QUICK_CAPTURE_DRAFT_DEBOUNCE_MS);
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      lastPrefillSigRef.current = "";
      prevDefaultWritableRef.current = defaultWritableSpaceId;
      prevDefaultInboxRef.current = defaultInboxSpaceId;
      prevWorkspaceIdRef.current = effectiveWorkspaceId;
      return;
    }
    const opening = !wasOpenRef.current;
    const prevWorkspaceId = prevWorkspaceIdRef.current;
    const workspaceChanged = prevWorkspaceId !== effectiveWorkspaceId;
    const workspaceSwitched =
      workspaceChanged &&
      ((prevWorkspaceId !== null && effectiveWorkspaceId !== null) ||
        !hasQuickCaptureDraftText(getValues()));
    const prefillChanged = prefillSignature !== lastPrefillSigRef.current && hasPrefillContent(prefill);
    wasOpenRef.current = true;
    lastPrefillSigRef.current = prefillSignature;
    prevWorkspaceIdRef.current = effectiveWorkspaceId;
    if (opening || prefillChanged || workspaceSwitched) {
      if (workspaceSwitched) {
        persistDraftDebounced.cancel();
      }
      suppressedValuesSigRef.current = null;
      prevDefaultWritableRef.current = defaultWritableSpaceId;
      prevDefaultInboxRef.current = defaultInboxSpaceId;
      const withPrefill = hasPrefillContent(prefill);
      if (withPrefill) prefillHydrateRef.current?.();
      const restored = withPrefill ? null : readQuickCaptureDraft(effectiveWorkspaceId);
      const init = resolveInitialQuickCaptureDraft(prefill, defaultWritableSpaceId, routePresetRef.current, restored);
      reset(init.formValues);
      setUi({
        ...INITIAL_CAPTURE_UI,
        showUrlField: Boolean(init.nextUrl || prefill?.showUrlField),
        showTagsField: init.hasTags,
        ingestSpaceId: defaultInboxSpaceId,
      });
      return;
    }
    const prevWritable = prevDefaultWritableRef.current;
    const prevInbox = prevDefaultInboxRef.current;
    prevDefaultWritableRef.current = defaultWritableSpaceId;
    prevDefaultInboxRef.current = defaultInboxSpaceId;
    if (defaultWritableSpaceId !== prevWritable) {
      const currentSpaceId = getValues("spaceId");
      const hasExplicitRouteSpace = Boolean(prefill?.spaceId ?? routePresetRef.current.spaceId);
      if (!hasExplicitRouteSpace && !form.getFieldState("spaceId").isDirty && (!currentSpaceId || currentSpaceId === prevWritable)) {
        setValue("spaceId", defaultWritableSpaceId, { shouldDirty: false });
      }
    }
    if (defaultInboxSpaceId !== prevInbox) {
      setUi((prev) =>
        !prev.ingestSpaceId || prev.ingestSpaceId === prevInbox
          ? { ...prev, ingestSpaceId: defaultInboxSpaceId }
          : prev,
      );
    }
  }, [open, prefill, prefillSignature, effectiveWorkspaceId, defaultInboxSpaceId, defaultWritableSpaceId, persistDraftDebounced, setUi, reset, form, getValues, setValue]);

  useEffect(() => {
    if (!open) return;
    const sig = JSON.stringify(toStoredDraft(watchedValues));
    if (suppressedValuesSigRef.current !== null) {
      if (sig === suppressedValuesSigRef.current) return;
      suppressedValuesSigRef.current = null;
    }
    persistDraftDebounced(watchedValues);
  }, [open, persistDraftDebounced, watchedValues]);

  useEffect(() => {
    if (open) return;
    persistDraftDebounced.flush();
  }, [open, persistDraftDebounced]);

  useEffect(
    () => () => {
      persistDraftDebounced.flush();
    },
    [persistDraftDebounced],
  );

  const suppressDraftForValues = useCallback((values: QuickCaptureFormValues) => {
    suppressedValuesSigRef.current = JSON.stringify(toStoredDraft(values));
  }, []);

  const clearDraftAfterCommit = useCallback(() => {
    // Cancel any queued persist and suppress the current snapshot so closing/unmounting within
    // the 400ms debounce window can never write the just-submitted draft back to storage.
    persistDraftDebounced.cancel();
    suppressedValuesSigRef.current = JSON.stringify(toStoredDraft(getValues()));
    clearQuickCaptureDraft(effectiveWorkspaceId);
  }, [effectiveWorkspaceId, getValues, persistDraftDebounced]);

  const discardDraft = useCallback(() => {
    clearDraftAfterCommit();
    const init = resolveInitialQuickCaptureDraft(
      null,
      defaultWritableSpaceId,
      routePresetRef.current,
      null,
    );
    reset(init.formValues);
    suppressDraftForValues(init.formValues);
    setUi({
      ...INITIAL_CAPTURE_UI,
      ingestSpaceId: defaultInboxSpaceId,
    });
  }, [clearDraftAfterCommit, defaultInboxSpaceId, defaultWritableSpaceId, reset, setUi, suppressDraftForValues]);

  return {
    form,
    watchedValues,
    setValue,
    getValues,
    clearDraftAfterCommit,
    suppressDraftForValues,
    discardDraft,
  };
}
