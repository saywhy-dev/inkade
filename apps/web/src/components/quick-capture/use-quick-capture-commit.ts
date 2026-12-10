import { useCallback } from "react";
import type { DrawerCaptureSubmission } from "../../features/capture/quick-capture-core.ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import type { useAppNavigation } from "../../features/shell/navigation.ts";
import type { QuickCaptureCreateIntent, QuickCaptureFormValues } from "./quick-capture-types.ts";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";

type FormApi = ReturnType<typeof useQuickCaptureFormState>;

interface CaptureMutations {
  readonly submitPending: boolean;
  readonly submitCapture: (values: DrawerCaptureSubmission) => Promise<void>;
}

export interface UseQuickCaptureCommitParams {
  readonly form: FormApi["form"];
  readonly getValues: FormApi["getValues"];
  readonly readLiveMarkdown: () => string;
  readonly toSubmission: () => DrawerCaptureSubmission;
  readonly mutations: CaptureMutations;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly resetComposer: () => void;
  readonly confirmEmptyDraft: () => void;
  readonly consumeExpandInFlight: () => boolean;
  readonly taskPending: boolean;
  readonly uploadingImage: boolean;
  readonly runTaskCreate: (intent: QuickCaptureCreateIntent) => Promise<void>;
  readonly createDocumentInline: (
    intent: QuickCaptureCreateIntent,
    values: QuickCaptureFormValues,
    liveMarkdown: string,
  ) => Promise<void>;
  readonly handleExpandToFullDraft: () => void;
}

/** Single commit funnel for the drawer: task mode, document mode, daily capture, Cmd+Enter. */
export function useQuickCaptureCommit({
  form,
  getValues,
  readLiveMarkdown,
  toSubmission,
  mutations,
  navigation,
  resetComposer,
  confirmEmptyDraft,
  consumeExpandInFlight,
  taskPending,
  uploadingImage,
  runTaskCreate,
  createDocumentInline,
  handleExpandToFullDraft,
}: UseQuickCaptureCommitParams) {
  const handleCreateIntent = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    if (mutations.submitPending || taskPending || uploadingImage) return;
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    if (values.mode === "task") {
      await runTaskCreate(intent);
      return;
    }
    if (!liveMarkdown.trim() && !values.title.trim()) {
      confirmEmptyDraft();
      return;
    }
    // `create & open` (and `create & dispatch`) needs the new document id, so it uses the same
    // local-first creation path directly instead of the fire-and-forget capture submit.
    if ((intent === "open" || intent === "dispatch") && values.mode !== "daily") {
      await createDocumentInline(intent, values, liveMarkdown);
      return;
    }
    await mutations.submitCapture(toSubmission());
    if (intent === "open" && values.mode === "daily") {
      // Daily captures land inside today's outline document — surface it instead of just closing.
      navigation.openDaily(getTodayDailyDate());
    }
  }, [confirmEmptyDraft, createDocumentInline, getValues, mutations, navigation, readLiveMarkdown, runTaskCreate, taskPending, toSubmission, uploadingImage]);

  const handleCaptureSubmit = form.handleSubmit(() => {
    void handleCreateIntent("create");
  });

  return {
    handleCreateIntent,
    handleCaptureSubmit,
    handleExpandToFullDraft,
    resetAfterCreate: resetComposer,
    consumeExpandInFlight,
  };
}
