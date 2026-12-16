import {
  asSpaceId,
  isPlainRecord,
  truncateText,
  type DocumentId,
  type EntityRef,
  type DocumentRecord,
  type OutlineNodeId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import {
  inferCaptureTitle,
  parseCaptureTags,
  prepareDailyCapture,
  resolveDailyCaptureSuffix,
  resolveDrawerTargetSpaceId,
  type DrawerCaptureSubmission,
} from "../features/capture/quick-capture-core.ts";
import { getTodayDailyDate } from "../features/shell/dates.ts";
import type { AppNavigationAdapter } from "../features/shell/navigation.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";

import {
  finalizeCaptureCommit,
  resolveCaptureCommitReceipt,
} from "./quick-capture/quick-capture-commit-receipt.ts";
export {
  attachCaptureAdeBinding,
  type CaptureAdeBindingInput,
} from "./quick-capture/quick-capture-commit-receipt.ts";
import {
  formatUninsertedAttachmentLinks,
  type AttachmentBindOutcome,
  type ReadyComposerAttachment,
} from "./quick-capture/quick-capture-types.ts";


interface CaptureSubmitDeps {
  readonly values: DrawerCaptureSubmission;
  readonly trimmed: string;
  readonly readyAttachments: readonly ReadyComposerAttachment[];
  readonly isOffline: boolean;
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly queryClient: QueryClient;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly localFirstCreateDoc: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly localFirstDailyAppend: ReturnType<typeof useLocalFirstDailyAppend>;
  readonly localFirstOutlineBatch: ReturnType<typeof useLocalFirstOutlineBatch>;
  readonly params: UseQuickCaptureMutationsParams;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

/** Executes one drawer capture and reports the receipt derived from the real commit outcome. */
async function performCaptureSubmit(deps: CaptureSubmitDeps): Promise<void> {
  const { values, params, t } = deps;
  const targetDailyDate = params.targetDailyDate ?? getTodayDailyDate();
  const result = await executeLocalFirstDrawerCapture({
    values, trimmed: deps.trimmed, todayDate: targetDailyDate, isOffline: deps.isOffline,
    defaultInboxSpaceId: params.defaultInboxSpaceId, defaultWritableSpaceId: params.defaultWritableSpaceId,
    defaultTitle: t("dialogs.defaultCaptureTitle"), readyAttachments: deps.readyAttachments,
    client: deps.client, queryClient: deps.queryClient, syncCtx: deps.syncCtx,
    localFirstCreateDoc: deps.localFirstCreateDoc, localFirstDailyAppend: deps.localFirstDailyAppend,
    localFirstOutlineBatch: deps.localFirstOutlineBatch,
  });
  const bindFailedCount = await bindCapturedAttachments({
    bindAttachments: params.bindAttachments, queryClient: deps.queryClient,
    docId: result.docId, readyAttachments: deps.readyAttachments,
  });
  const receipt = resolveCaptureCommitReceipt({
    values,
    defaultInboxSpaceId: params.defaultInboxSpaceId,
    defaultWritableSpaceId: params.defaultWritableSpaceId,
    spaces: params.spaces,
    isOffline: deps.isOffline,
    documentTitle: result.title,
    targetDate: targetDailyDate,
    attachmentFailureCount: bindFailedCount,
    t,
  });
  const openTarget =
    params.navigation !== undefined
      ? () => {
          if (values.target === "daily") {
            params.navigation?.openDaily(
              targetDailyDate,
              result.nodeId ? { nodeId: result.nodeId } : undefined,
            );
          } else if (result.docId) {
            params.navigation?.openDocument(result.docId);
          }
        }
      : undefined;

  // If any attachment failed to bind, keep the local originals, draft, and drawer open so the
  // recovery CTA retries ONLY failed attachments against the already-created target.
  if (bindFailedCount > 0) {
    if (openTarget) {
      inkadeNotifier.withAction({
        title: receipt.title,
        description: receipt.description,
        actionLabel: receipt.actionLabel,
        onAction: openTarget,
        type: "warning",
        timeout: 8000,
      });
    } else {
      inkadeNotifier.warning(receipt.title, receipt.description);
    }
    return;
  }
  const description = values.markForAde ? t("dialogs.queuedForAdeHint") : receipt.description;
  if (openTarget) {
    inkadeNotifier.withAction({
      title: receipt.title,
      description,
      actionLabel: receipt.actionLabel,
      onAction: openTarget,
      type: receipt.severity,
    });
  } else {
    inkadeNotifier.success(receipt.title, description);
  }
  await finalizeCaptureCommit({
    values, result, trimmed: deps.trimmed, isOffline: deps.isOffline,
    client: deps.client, queryClient: deps.queryClient,
    clearAttachments: params.clearAttachments, onClose: params.onClose, t,
  });
}

export interface UseQuickCaptureMutationsParams {
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly spaces?: readonly Space[] | undefined;
  readonly targetDailyDate?: string | undefined;
  readonly navigation?: AppNavigationAdapter | undefined;
  readonly ingestSpaceId: SpaceId | "";
  readonly getValues: () => DrawerCaptureSubmission;
  readonly getReadyAttachments?: (() => readonly ReadyComposerAttachment[]) | undefined;
  /** Binds through the QuickCapture attachment owner so failed binds retain local originals. */
  readonly bindAttachments?: ((
    target: EntityRef,
    attachments: readonly ReadyComposerAttachment[],
    spaceId?: SpaceId,
  ) => Promise<AttachmentBindOutcome>) | undefined;
  readonly clearAttachments?: (() => void) | undefined;
  readonly hasPendingAttachmentRecovery?: (() => boolean) | undefined;
  readonly onIngested: (res: { readonly document: DocumentRecord; readonly mirroredImages: number }) => void;
  readonly onAudioTranscribed: (text: string) => void;
  readonly onClose: () => void;
}

async function bindCapturedAttachments(params: {
  readonly bindAttachments?: UseQuickCaptureMutationsParams["bindAttachments"];
  readonly queryClient: QueryClient;
  readonly docId: DocumentId | null;
  readonly readyAttachments: readonly ReadyComposerAttachment[];
}): Promise<number> {
  if (!params.bindAttachments || !params.docId || params.readyAttachments.length === 0) return 0;
  const outcome = await params.bindAttachments(
    { entityType: "document", entityId: params.docId },
    params.readyAttachments,
  );
  await Promise.all(
    inkadeInvalidations.documentChanged(params.queryClient, { documentId: params.docId }),
  );
  return outcome.failures.length;
}

export async function resolveExistingDailyDocumentId(params: {
  readonly todayDate: string;
  readonly queryClient: QueryClient;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly isOffline: boolean;
}): Promise<DocumentId | null> {
  const { todayDate, queryClient, syncCtx, client, isOffline } = params;
  const cached = queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(todayDate));
  if (cached?.document.id) return cached.document.id;
  if (syncCtx?.replicaStore) {
    const docs = await syncCtx.replicaStore.listEntities<DocumentRecord>("document");
    for (const entity of docs) {
      if (
        isPlainRecord(entity.data) &&
        entity.data.dailyDate === todayDate &&
        entity.data.trashedAt === null &&
        entity.data.kind === "outline"
      ) {
        return entity.data.id;
      }
    }
  }
  if (isOffline) return null;
  const daily = await client.documents.getDaily(todayDate);
  return daily.document.id;
}

export function isCaptureCurrentlyOffline(online: boolean | undefined): boolean {
  return online === false || (typeof navigator !== "undefined" && navigator.onLine === false);
}

async function executeLocalFirstDrawerCapture(ctx: {
  readonly values: DrawerCaptureSubmission;
  readonly trimmed: string;
  readonly todayDate: string;
  readonly isOffline: boolean;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly defaultTitle: string;
  readonly readyAttachments: readonly ReadyComposerAttachment[];
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly queryClient: QueryClient;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly localFirstCreateDoc: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly localFirstDailyAppend: ReturnType<typeof useLocalFirstDailyAppend>;
  readonly localFirstOutlineBatch: ReturnType<typeof useLocalFirstOutlineBatch>;
}): Promise<{ readonly mode: "daily" | "doc"; readonly docId: DocumentId | null; readonly nodeId: OutlineNodeId | null; readonly title: string }> {
  const { values, trimmed, todayDate, isOffline, client, queryClient, syncCtx, readyAttachments } = ctx;
  const attachmentLinks = formatUninsertedAttachmentLinks(readyAttachments);
  if (values.target === "daily") {
    const dailyText = attachmentLinks
      ? trimmed
        ? `${trimmed}${trimmed.includes("\n") ? "\n" : " "}${attachmentLinks}`
        : attachmentLinks
      : trimmed;
    const isTodo = values.captureAsTodo || values.markForAde;
    const prepared = prepareDailyCapture({
      markdown: dailyText,
      suffixMarkdown: resolveDailyCaptureSuffix(values),
      isTodo,
      tempIdPrefix: "qc_",
    });
    if (prepared.isMultiLineStructured) {
      const dailyDocId = await resolveExistingDailyDocumentId({ todayDate, queryClient, syncCtx, client, isOffline });
      if (dailyDocId) {
        const res = await ctx.localFirstOutlineBatch.mutateAsync({
          documentId: dailyDocId,
          dailyDate: todayDate,
          operations: prepared.batchOperations,
        });
        return {
          mode: "daily",
          docId: res.documentId,
          nodeId: prepared.firstTempId ? (res.tempIdMap[prepared.firstTempId] ?? null) : null,
          title: truncateText(dailyText, 80),
        };
      }
    }
    const appended = await ctx.localFirstDailyAppend.mutateAsync({
      date: todayDate,
      input: { contentMarkdown: prepared.singleLineMarkdown, checked: isTodo ? false : null },
    });
    return { mode: "daily", docId: appended.documentId, nodeId: appended.node.id, title: truncateText(dailyText, 80) };
  }

  const targetSpaceId = resolveDrawerTargetSpaceId(values, ctx.defaultInboxSpaceId, ctx.defaultWritableSpaceId);
  const titleFallback = readyAttachments[0]?.filename ?? ctx.defaultTitle;
  const title = inferCaptureTitle(trimmed, values.title, titleFallback, 72);
  const created = await ctx.localFirstCreateDoc.mutateAsync({
    spaceId: targetSpaceId,
    kind: values.target === "space" ? "article" : "clip",
    title,
    contentMarkdown: trimmed,
    tags: parseCaptureTags(values.tagsText, trimmed),
    ...(values.sourceUrl.trim() ? { sourceUrl: values.sourceUrl.trim() } : {}),
  });
  return { mode: "doc", docId: created.document.id, nodeId: null, title };
}

export function useQuickCaptureMutations(params: UseQuickCaptureMutationsParams) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const localFirstDailyAppend = useLocalFirstDailyAppend();
  const localFirstOutlineBatch = useLocalFirstOutlineBatch();
  const [submitPending, setSubmitPending] = useState(false);

  const isOffline = isCaptureCurrentlyOffline(syncState?.online);

  const ingestUrlMutation = useInkadeMutation(
    {
      mutationFn: async (sdkClient, urlToIngest: string) => {
        if (isCaptureCurrentlyOffline(syncCtx?.engine?.getState().online)) {
          throw new Error(t("sync.statusOffline"));
        }
        const { text, tagsText, target, spaceId } = params.getValues();
        const fallbackSpaceId =
          target === "space" && spaceId.trim()
            ? asSpaceId(spaceId.trim())
            : params.ingestSpaceId || params.defaultInboxSpaceId;
        return sdkClient.clips.ingestUrl({
          url: urlToIngest,
          spaceId: fallbackSpaceId,
          tags: parseCaptureTags(tagsText, text),
          mirrorImages: true,
          saveHtmlSnapshot: true,
        });
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        inkadeInvalidations.documentChanged(qc, { documentId: data.document.id, kind: data.document.kind }),
    },
    {
      onSuccess: (res) => {
        params.onIngested(res);
        inkadeNotifier.success(t("dialogs.ingestSuccessTitle"), res.document.title);
      },
      onError: (err) => inkadeNotifier.error(t("dialogs.ingestFailed"), err),
    },
  );

  const transcribeAudioMutation = useInkadeMutation(
    {
      mutationFn: (sdkClient, vars: { readonly file: File; readonly target: "daily" | "clip" }) =>
        sdkClient.ingestAudio.transcribe({
          file: vars.file,
          filename: vars.file.name,
          target: vars.target,
          spaceId: params.defaultInboxSpaceId,
        }),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      onSuccess: (res) => {
        params.onAudioTranscribed(res.text);
        inkadeNotifier.success(t("ingestHub.audioSuccessToast"));
      },
      onError: (err) => inkadeNotifier.error(t("ingestHub.audioFailedToast"), err),
    },
  );

  const submitCapture = useCallback(
    async (values: DrawerCaptureSubmission) => {
      const trimmed = values.text.trim();
      const readyAttachments = params.getReadyAttachments?.() ?? [];
      if (!trimmed && readyAttachments.length === 0) {
        inkadeNotifier.error(t("dialogs.quickCaptureFailed"), new Error(t("dialogs.quickCaptureEmptyError")));
        return;
      }
      // Never re-create a document whose attachment bind failed on a previous submit.
      if (params.hasPendingAttachmentRecovery?.()) {
        inkadeNotifier.error(t("dialogs.attachmentBindRetryRequired"));
        return;
      }
      setSubmitPending(true);
      try {
        await performCaptureSubmit({
          values, trimmed, readyAttachments, isOffline, client, queryClient, syncCtx,
          localFirstCreateDoc, localFirstDailyAppend, localFirstOutlineBatch, params, t,
        });
      } catch (err) {
        inkadeNotifier.error(t("dialogs.quickCaptureFailed"), err);
      } finally {
        setSubmitPending(false);
      }
    },
    [client, isOffline, localFirstCreateDoc, localFirstDailyAppend, localFirstOutlineBatch, params, queryClient, syncCtx, t],
  );

  return { ingestUrlMutation, transcribeAudioMutation, submitPending, submitCapture, isOffline };
}
