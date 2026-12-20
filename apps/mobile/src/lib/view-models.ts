import {
  CORE_ENTITY_TYPES,
  SYNC_OP_NAMES,
  type Space,
  type SpaceId,
  type SyncMutationOp,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import type { MobileFetchStatus } from "../api/mobile-http-transport.ts";
import {
  resolveMobileUserFacingError,
  type MobileErrorTranslationKey,
} from "./errors.ts";
import type { MobileToastItem } from "../store/app-store.ts";
import { DARK_ACCENTS, MOBILE_SEMANTIC_COLORS_DARK } from "../theme/token-palettes.ts";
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
 * `ToastHost` always renders on a dark capsule (`#1C1E23` / `#23252B`), so light-theme
 * dark colors (especially mono `#262626` primary) lift onto dark-surface high-contrast values.
 */
export function resolveToastAccentColor(
  theme: MobileTheme,
): Readonly<Record<MobileToastItem["tone"], string>> {
  if (!theme.isDark) {
    return {
      success: MOBILE_SEMANTIC_COLORS_DARK.success,
      warning: MOBILE_SEMANTIC_COLORS_DARK.warning,
      error: MOBILE_SEMANTIC_COLORS_DARK.destructive,
      default: DARK_ACCENTS[theme.accentPreset].primary,
    };
  }
  return {
    success: theme.colors.success,
    warning: theme.colors.warning,
    error: theme.colors.destructive,
    default: theme.colors.actionTint,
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
  readonly kind: string;
  readonly errorText: string;
  readonly technicalDetail?: string | undefined;
  readonly isUnknownWriteOutcome: boolean;
  readonly allowBlindRetry: boolean;
}

function formatMobileSyncOpLabel(op: SyncMutationOp): string {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    return `${op.op}:${op.entityType}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    return `${op.transition}:${op.entityType}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    return `${op.relation}.${op.action}`;
  }
  return op.op;
}

function summarizeMutationTitle(record: DeadLetterRecord): string {
  const { op } = record;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return op.payload.title?.trim() || op.entityId;
  }
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    return `Daily · ${op.date}`;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    return op.documentId;
  }
  return op.entityId;
}

export function formatDeadLetterItemViewModel(
  item: DeadLetterRecord,
  unknownErrorLabel: string,
  t?: (key: MobileErrorTranslationKey) => string,
): DeadLetterItemViewModel {
  const translator: (key: MobileErrorTranslationKey) => string =
    t ?? (() => unknownErrorLabel);
  const resolved = resolveMobileUserFacingError(
    { code: item.errorCode, message: item.errorMessage },
    translator,
    { isWriteOperation: true },
  );
  return {
    id: item.mutationId,
    title: summarizeMutationTitle(item),
    kind: formatMobileSyncOpLabel(item.op),
    errorText: resolved.userMessage,
    ...(resolved.technicalDetail ? { technicalDetail: resolved.technicalDetail } : {}),
    isUnknownWriteOutcome: resolved.isUnknownWriteOutcome,
    allowBlindRetry: resolved.allowBlindRetry,
  };
}

export type FetchStatusTranslationKey =
  | "sync.statusIdle"
  | "sync.statusSyncing"
  | "sync.statusOffline"
  | "sync.statusSessionExpired"
  | "sync.statusRevoked";

/**
 * Maps `MobileFetchStatus` to an existing `@inkade/i18n` status label key.
 */
export function resolveFetchStatusTranslationKey(
  status: MobileFetchStatus,
): FetchStatusTranslationKey {
  switch (status) {
    case "fetching":
    case "retrying":
      return "sync.statusSyncing";
    case "offline_paused":
      return "sync.statusOffline";
    case "session_expired":
      return "sync.statusSessionExpired";
    case "revoked":
      return "sync.statusRevoked";
    case "idle":
      return "sync.statusIdle";
  }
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
  const errorReason = webError.code ? String(webError.code) : offlineFallbackLabel;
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
