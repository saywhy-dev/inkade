import { truncateText, type DocumentId, type OutlineNodeId, type Space, type SpaceId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import type { useInkadeClient } from "@inkade/sdk/react";
import type { QueryClient } from "@tanstack/react-query";
import type { DrawerCaptureSubmission } from "../../features/capture/quick-capture-core.ts";
import { resolveDrawerTargetSpaceId } from "../../features/capture/quick-capture-core.ts";
import { buildQuickCaptureReceipt } from "../../features/capture/quick-capture-receipt.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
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
    params.values.target === "daily"
      ? "daily_outline"
      : params.values.target === "inbox"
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
    isInbox: params.values.target === "inbox",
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

export interface CaptureAdeBindingInput {
  readonly docId: DocumentId;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly title: string;
  readonly excerpt: string;
}

/**
 * Attaches the "queued for ADE" thread binding *after* the capture document already exists.
 *
 * The binding write is a secondary side effect: when it fails the capture is still committed, so the
 * caller must never surface this as a capture failure (that would invite a duplicate retry).
 */
export async function attachCaptureAdeBinding(params: {
  readonly client: ReturnType<typeof useInkadeClient>;
  readonly queryClient: QueryClient;
  readonly input: CaptureAdeBindingInput;
}): Promise<boolean> {
  const { client, queryClient, input } = params;
  try {
    await client.threadBindings.upsert({
      target: { entityType: "document", entityId: input.docId },
      anchor: input.nodeId ? { nodeId: input.nodeId } : null,
      adeKind: "any",
      externalThreadId: `thr_pending_${Date.now().toString(36)}`,
      title: input.title,
      status: "queued",
      lastSummary: input.excerpt,
      unreadResult: false,
    });
    await Promise.all(inkadeInvalidations.threadBindingChanged(queryClient));
    return true;
  } catch {
    // intentional-fallback: the capture document already committed; a failed optional ADE binding
    // must degrade to a warning toast instead of surfacing a failed capture (which invites a retry
    // and duplicates the document).
    return false;
  }
}

/** Closes the committed capture and attaches the optional ADE pickup binding. */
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
  readonly clearAttachments?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<void> {
  clearQuickCaptureDraft();
  params.clearAttachments?.();
  params.onClose();
  if (!params.values.markForAde || !params.result.docId || params.isOffline) return;
  const bound = await attachCaptureAdeBinding({
    client: params.client,
    queryClient: params.queryClient,
    input: {
      docId: params.result.docId,
      nodeId: params.result.nodeId,
      title: params.result.title,
      excerpt: truncateText(params.trimmed || params.result.title, 240),
    },
  });
  if (!bound) inkadeNotifier.error(params.t("quickCapture.adeBindingFailed"));
}
