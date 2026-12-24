import {
  MOBILE_CAPTURE_MORPH_MODES,
  type DocumentId,
  type SpaceId,
  type TaskId,
} from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core/pure";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeClient } from "../api/client.ts";
import { resolveCaptureDocumentKind } from "../lib/capture-intent.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
import type { useAppStore } from "../store/app-store.ts";
import {
  executeClipCapture,
  executeDailyCapture,
  executeDocumentCapture,
  executeInboxCapture,
  executeTaskCapture,
} from "./capture-submit-executors.ts";
import type { CaptureFormState } from "./useCaptureFormState.ts";
import type {
  LocalFirstCreateDocumentInput,
  LocalFirstCreateTaskInput,
  LocalFirstDailyAppendInput,
  LocalFirstOutlineBatchInput,
  LocalFirstOutlineBatchResult,
} from "@inkade/client-runtime";
import type { IngestClipUrlInput } from "@inkade/core";

export interface CaptureSubmitOutcome {
  readonly done: boolean;
  readonly documentId?: DocumentId | undefined;
  readonly bindDocumentId?: DocumentId | undefined;
  readonly taskId?: TaskId | undefined;
}

export interface CaptureSubmitMutations {
  readonly createDoc: {
    readonly mutateAsync: (vars: LocalFirstCreateDocumentInput) => Promise<{ readonly document: { readonly id: DocumentId } }>;
  };
  readonly outlineBatch: {
    readonly mutateAsync: (vars: LocalFirstOutlineBatchInput) => Promise<LocalFirstOutlineBatchResult>;
  };
  readonly dailyAppend: {
    readonly mutateAsync: (vars: LocalFirstDailyAppendInput) => Promise<unknown>;
  };
  readonly taskMutations: {
    readonly create: {
      readonly mutateAsync: (vars: LocalFirstCreateTaskInput) => Promise<{ readonly task: { readonly id: TaskId } | null }>;
    };
  };
  readonly ingestClip: {
    readonly mutateAsync: (input: IngestClipUrlInput) => Promise<{
      readonly document: { readonly title: string };
      readonly mirroredImages: number;
    }>;
  };
}

export async function runCaptureSubmit(params: {
  readonly form: CaptureFormState;
  readonly cleanContent: string;
  readonly tags: readonly string[];
  readonly isShareCapture: boolean;
  readonly hasPhotoAttachments: boolean;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly isOnline: boolean;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly mutations: CaptureSubmitMutations;
}): Promise<CaptureSubmitOutcome> {
  const {
    form,
    cleanContent,
    tags,
    isShareCapture,
    hasPhotoAttachments,
    defaultSpaceId,
    client,
    isOnline,
    hapticsEnabled,
    showToast,
    t,
    mutations,
  } = params;

  if (form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task) {
    const outcome = await executeTaskCapture({
      cleanContent,
      rawTitle: form.title,
      tags,
      defaultSpaceId,
      client,
      isOnline,
      showToast,
      t,
      createTask: (vars) => mutations.taskMutations.create.mutateAsync(vars),
    });
    if (outcome.ok) void triggerOutcomeHaptic(hapticsEnabled, "success");
    return {
      done: outcome.ok,
      ...(outcome.taskId ? { taskId: outcome.taskId } : {}),
    };
  }

  if (
    form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Article ||
    form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Outline
  ) {
    const toastKey =
      form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Article
        ? ("mobile.capture.createdArticleToast" as const)
        : ("mobile.capture.createdOutlineToast" as const);
    const trimmedUrl = form.url.trim();
    const safeUrl = isStrictHttpUrl(trimmedUrl) ? trimmedUrl : "";
    const outcome = await executeDocumentCapture({
      kind: resolveCaptureDocumentKind(form.mode),
      toastKey,
      cleanContent,
      rawTitle: form.title,
      tags,
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      isShareCapture,
      hasPhotoAttachments,
      defaultSpaceId,
      client,
      isOnline,
      showToast,
      t,
      createDocument: (vars) => mutations.createDoc.mutateAsync(vars),
      createOutlineBatch:
        form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Outline
          ? (vars) => mutations.outlineBatch.mutateAsync(vars)
          : undefined,
    });
    if (outcome.ok) void triggerOutcomeHaptic(hapticsEnabled, "success");
    return {
      done: outcome.ok,
      ...(outcome.documentId ? { documentId: outcome.documentId } : {}),
    };
  }

  if (form.target === MOBILE_CAPTURE_TARGETS.byKey.Clip) {
    return {
      done: await executeClipCapture({
        cleanUrl: form.url.trim(),
        rawTitle: form.title,
        tags,
        spaceId: defaultSpaceId,
        isShareCapture,
        client,
        isOnline,
        hapticsEnabled,
        showToast,
        t,
        ingestUrl: (input) => mutations.ingestClip.mutateAsync(input),
      }),
    };
  }

  if (form.target === MOBILE_CAPTURE_TARGETS.byKey.Daily) {
    await executeDailyCapture({
      cleanContent,
      tags,
      isOnline,
      showToast,
      t,
      dailyAppend: (vars) => mutations.dailyAppend.mutateAsync(vars),
    });
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    return { done: true };
  }

  let createdDocumentId: DocumentId | undefined;
  const ok = await executeInboxCapture({
    cleanContent,
    cleanUrl: form.url.trim(),
    rawTitle: form.title,
    tags,
    isShareCapture,
    hasPhotoAttachments,
    defaultSpaceId,
    client,
    isOnline,
    showToast,
    t,
    createDocument: async (vars) => {
      const res = await mutations.createDoc.mutateAsync(vars);
      createdDocumentId = res.document.id;
      return res;
    },
  });
  if (ok) void triggerOutcomeHaptic(hapticsEnabled, "success");
  return {
    done: ok,
    ...(createdDocumentId ? { bindDocumentId: createdDocumentId } : {}),
  };
}
