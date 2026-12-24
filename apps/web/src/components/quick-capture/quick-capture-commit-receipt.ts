import {
  QUICK_CAPTURE_DESTINATIONS,
  truncateText,
  type BridgeSessionRecord,
  type DocumentId,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  BRIDGE_SESSION_STATUSES,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import type { useInkadeClient } from "@inkade/sdk/react";
import type { QueryClient } from "@tanstack/react-query";
import type { DrawerCaptureSubmission } from "../../features/capture/quick-capture-core.ts";
import { resolveDrawerTargetSpaceId } from "../../features/capture/quick-capture-core.ts";
import { buildQuickCaptureReceipt } from "../../features/capture/quick-capture-receipt.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
import {
  executeDispatchAde,
  type DispatchAdeEmbedHost,
  type DispatchAdeExecutionResult,
} from "../../features/shell/dispatch-ade/dispatch-ade-helpers.ts";
import {
  copyTextWithHostFallback,
  getEmbedHostBridgeAdapter,
} from "../../features/shell/embed-host-bridge.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";

export interface CaptureCommitReceipt {
  readonly title: string;
  readonly description: string | undefined;
  readonly actionLabel: string;
  readonly severity: "success" | "warning";
  readonly partial: boolean;
}

/** Derives the commit receipt from the real mode, space, target date, and attachment outcome. */
export function resolveCaptureCommitReceipt(params: {
  readonly values: DrawerCaptureSubmission;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly spaces: readonly Space[] | undefined;
  readonly isOffline: boolean;
  readonly documentTitle: string;
  readonly targetDate?: string | undefined;
  readonly attachmentFailureCount: number;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): CaptureCommitReceipt {
  const targetKind =
    params.values.target === QUICK_CAPTURE_DESTINATIONS.byKey.Daily
      ? "daily_outline"
      : params.values.target === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox
        ? "clip"
        : "document";
  const receipt = buildQuickCaptureReceipt({
    targetKind,
    spaceId: resolveDrawerTargetSpaceId(
      params.values,
      params.defaultInboxSpaceId,
      params.defaultWritableSpaceId,
    ),
    spaces: params.spaces ?? [],
    isInbox: params.values.target === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox,
    isOffline: params.isOffline,
    attachmentFailureCount: params.attachmentFailureCount,
    documentTitle: params.documentTitle,
    targetDate: params.targetDate,
    t: params.t,
  });
  return {
    title: receipt.title,
    description: receipt.description,
    actionLabel: receipt.actionLabel,
    severity: receipt.severity,
    partial: receipt.partial,
  };
}

export interface CaptureExternalAiInput {
  readonly docId: DocumentId;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly title: string;
  readonly excerpt: string;
}

export interface DispatchCaptureContextParams {
  readonly input: CaptureExternalAiInput;
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly embedHost?: DispatchAdeEmbedHost | null | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly copyText?: ((text: string) => Promise<boolean>) | undefined;
}

/**
 * Hands a committed capture off to external AI without fabricating an unclaimed pending binding.
 * It routes to a live Embed host spawn, a live online Bridge session, or a structured clipboard copy.
 */
export async function dispatchCaptureContextToExternalAi(
  params: DispatchCaptureContextParams,
): Promise<DispatchAdeExecutionResult> {
  const { input } = params;
  return executeDispatchAde(
    {
      target: {
        target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: input.docId },
        title: input.title,
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        excerpt: input.excerpt,
      },
      payload: {
        prompt: "",
        mentionedDocIds: [],
        templateId: null,
        suggestionMode: true,
        adeKind: "any",
      },
      docsById: new Map(),
    },
    {
      client: params.client,
      embedHost: params.embedHost ?? getEmbedHostBridgeAdapter(),
      onlineBridgeSessions: params.onlineBridgeSessions ?? [],
      copyText: params.copyText ?? copyTextWithHostFallback,
    },
  );
}

/** Closes the committed capture and hands it off to external AI when requested. */
export async function finalizeCaptureCommit(params: {
  readonly values: DrawerCaptureSubmission;
  readonly result: {
    readonly docId: DocumentId | null;
    readonly nodeId: OutlineNodeId | null;
    readonly title: string;
  };
  readonly trimmed: string;
  readonly isOffline: boolean;
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly queryClient: QueryClient;
  readonly embedHost?: DispatchAdeEmbedHost | null | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly copyText?: ((text: string) => Promise<boolean>) | undefined;
  readonly clearAttachments?: (() => void) | undefined;
  readonly clearDraft?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<void> {
  if (params.clearDraft) params.clearDraft();
  else clearQuickCaptureDraft();
  params.clearAttachments?.();
  params.onClose();
  if (!params.values.markForAde || !params.result.docId || params.isOffline) return;
  const embedHost = params.embedHost ?? getEmbedHostBridgeAdapter();
  let onlineBridgeSessions = params.onlineBridgeSessions;
  if (!onlineBridgeSessions && !embedHost?.canSpawnThread) {
    try {
      onlineBridgeSessions = await params.client.threadBindings.listBridgeSessions({
        status: BRIDGE_SESSION_STATUSES.byKey.Online,
      });
    } catch {
      onlineBridgeSessions = [];
    }
  }
  const outcome = await dispatchCaptureContextToExternalAi({
    input: {
      docId: params.result.docId,
      nodeId: params.result.nodeId,
      title: params.result.title,
      excerpt: truncateText(params.trimmed || params.result.title, 240),
    },
    client: params.client,
    embedHost,
    onlineBridgeSessions: onlineBridgeSessions ?? [],
    copyText: params.copyText,
  });
  if (outcome.route === "copy" && !outcome.copied) {
    inkadeNotifier.error(params.t("quickCapture.adeBindingFailed"));
    return;
  }
  if (outcome.route === "bridge") {
    await Promise.all([
      ...inkadeInvalidations.threadBindingChanged(params.queryClient),
      ...inkadeInvalidations.wakeChanged(params.queryClient),
    ]).catch(() => undefined);
  }
}
