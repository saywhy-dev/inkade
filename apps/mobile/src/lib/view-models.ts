import type { Space, SpaceId } from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { OfflineQueuedMutation } from "@inkade/sdk/offline";
import type { MobileToastItem } from "../store/app-store.ts";
import type { MobileTheme } from "../theme/tokens.ts";

export interface OfflineBannerInput {
  readonly isOnline: boolean;
  readonly isSyncingQueue: boolean;
  readonly pendingMutationCount: number;
  readonly deadLetterMutationCount: number;
}

export type OfflineBannerMessageKey =
  | "mobile.offline.bannerSyncing"
  | "mobile.offline.bannerDeadLetter"
  | "mobile.offline.bannerOfflineQueued"
  | "mobile.offline.bannerOffline"
  | "mobile.offline.bannerQueued";

export interface OfflineBannerViewModel {
  readonly tone: "destructive" | "warning";
  readonly icon: "danger" | "sync" | "offline";
  readonly messageKey: OfflineBannerMessageKey;
  readonly messageParams?: { readonly count: number } | undefined;
  readonly showManageDeadLetter: boolean;
  readonly showSyncNow: boolean;
}

/**
 * Pure selector deriving offline status bar presentation without nested ternaries.
 */
export function resolveOfflineBannerState(
  state: OfflineBannerInput,
): OfflineBannerViewModel | null {
  const { isOnline, isSyncingQueue, pendingMutationCount, deadLetterMutationCount } = state;
  if (isOnline && !isSyncingQueue && pendingMutationCount === 0 && deadLetterMutationCount === 0) {
    return null;
  }

  const hasDeadLetterOnly =
    deadLetterMutationCount > 0 && !isSyncingQueue && isOnline && pendingMutationCount === 0;

  let icon: OfflineBannerViewModel["icon"] = "offline";
  if (hasDeadLetterOnly) {
    icon = "danger";
  } else if (isOnline) {
    icon = "sync";
  }

  let messageKey: OfflineBannerMessageKey;
  let messageParams: { readonly count: number } | undefined;
  if (isSyncingQueue) {
    messageKey = "mobile.offline.bannerSyncing";
  } else if (deadLetterMutationCount > 0 && isOnline) {
    messageKey = "mobile.offline.bannerDeadLetter";
    messageParams = { count: deadLetterMutationCount };
  } else if (!isOnline) {
    if (pendingMutationCount > 0) {
      messageKey = "mobile.offline.bannerOfflineQueued";
      messageParams = { count: pendingMutationCount };
    } else if (deadLetterMutationCount > 0) {
      messageKey = "mobile.offline.bannerDeadLetter";
      messageParams = { count: deadLetterMutationCount };
    } else {
      messageKey = "mobile.offline.bannerOffline";
    }
  } else {
    messageKey = "mobile.offline.bannerQueued";
    messageParams = { count: pendingMutationCount };
  }

  return {
    tone: hasDeadLetterOnly ? "destructive" : "warning",
    icon,
    messageKey,
    ...(messageParams ? { messageParams } : {}),
    showManageDeadLetter: deadLetterMutationCount > 0,
    showSyncNow: isOnline && pendingMutationCount > 0 && !isSyncingQueue,
  };
}

/**
 * Exhaustive lookup table mapping toast tones to semantic mobile theme colors.
 */
export function resolveToastAccentColor(
  theme: MobileTheme,
): Readonly<Record<MobileToastItem["tone"], string>> {
  return {
    success: theme.colors.success,
    warning: theme.colors.warning,
    error: theme.colors.destructive,
    default: theme.colors.primary,
  };
}

export function formatPrincipalDisplayName(
  whoami: WhoAmIScopeResponse | null | undefined,
  fallback = "",
): string {
  if (!whoami) return fallback;
  return whoami.tokenName || whoami.principalKind || fallback;
}

export interface DeadLetterItemViewModel {
  readonly id: string;
  readonly title: string;
  readonly kind: OfflineQueuedMutation["kind"];
  readonly errorText: string;
}

function summarizeMutationTitle(mutation: OfflineQueuedMutation): string {
  switch (mutation.kind) {
    case "create_document":
      return mutation.input.title?.trim() || mutation.id;
    case "update_document":
      return mutation.input.title ?? mutation.documentId;
    case "daily_append":
      return `Daily · ${mutation.date}`;
    case "batch_outline":
      return mutation.documentId;
  }
}

export function formatDeadLetterItemViewModel(
  item: OfflineQueuedMutation,
  unknownErrorLabel: string,
): DeadLetterItemViewModel {
  const statusPrefix =
    item.lastError?.status !== undefined ? `HTTP ${item.lastError.status} · ` : "";
  return {
    id: item.id,
    title: summarizeMutationTitle(item),
    kind: item.kind,
    errorText: `${statusPrefix}${item.lastError?.message ?? unknownErrorLabel}`,
  };
}

export interface WebLoadError {
  readonly code?: number | undefined;
  readonly message: string;
}

export interface WebFallbackViewState {
  readonly showFallbackOverlay: boolean;
  readonly errorReason: string;
}

export function resolveWebFallbackViewState(
  webError: WebLoadError | null,
  isOnline: boolean,
  webReady: boolean,
  offlineFallbackLabel: string,
): WebFallbackViewState {
  const showFallbackOverlay = Boolean(webError) || (!isOnline && !webReady);
  if (!webError) {
    return { showFallbackOverlay, errorReason: offlineFallbackLabel };
  }
  const errorReason = webError.code ? String(webError.code) : webError.message;
  return { showFallbackOverlay, errorReason };
}

export function selectActiveSpaces(spaces: readonly Space[]): readonly Space[] {
  return spaces.filter((s) => !s.archivedAt);
}

export function resolveDefaultCaptureSpaceId(
  selectedSpaceId: SpaceId | undefined,
  visibleSpaces: readonly Space[],
): SpaceId | undefined {
  if (selectedSpaceId && visibleSpaces.some((s) => s.id === selectedSpaceId)) {
    return selectedSpaceId;
  }
  return visibleSpaces.find((s) => s.slug === "inbox")?.id ?? visibleSpaces[0]?.id;
}

export function deriveCaptureTitle(
  rawTitle: string,
  cleanContent: string,
  fallbackTitle: string,
): string {
  const trimmedTitle = rawTitle.trim();
  if (trimmedTitle) return trimmedTitle;
  const firstLine = cleanContent.split(/\r?\n/)[0]?.trim().slice(0, 80);
  return firstLine || fallbackTitle;
}
