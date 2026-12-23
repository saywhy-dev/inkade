import { formatMarkdownBlockquote } from "@inkade/clipper-core/utils";
import {
  formatHostDisplayName,
  isNeutralHostKind,
  type AdeKind,
  type AdeThreadStatus,
  type CommentColor,
  type DocumentId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { formatQueueItemErrorText } from "../../core/offline-queue-policy.ts";
import { probeLocalInkadeServers } from "../../core/local-probe.ts";
import { findCatalogOption, HIGHLIGHT_COLORS } from "../../shared/clipper-catalog.ts";
import { generateNonce, savePendingPairingSession } from "../../shared/storage/pairing.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  normalizeServerUrl,
  resolveWebAppBaseUrl,
  resolveWebAppDocUrl,
} from "../../shared/storage/settings.ts";
import type { ClipperOfflineQueueItem, ClipperSettings } from "../../shared/storage/types.ts";
import { getWebExt } from "../../shared/webext.ts";

export type ClipperTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface ClipperUiStatus {
  readonly kind: "success" | "error";
  readonly text: string;
  readonly docId?: DocumentId | undefined;
  readonly queuedOffline?: boolean | undefined;
}

export function statusSuccess(
  text: string,
  docId?: DocumentId,
  options?: { readonly queuedOffline?: boolean | undefined },
): ClipperUiStatus {
  return {
    kind: "success",
    text,
    ...(docId ? { docId } : {}),
    ...(options?.queuedOffline ? { queuedOffline: true } : {}),
  };
}

export function statusError(text: string): ClipperUiStatus {
  return { kind: "error", text };
}

export interface QueueItemPresentation {
  readonly isDead: boolean;
  readonly badgeVariant: "destructive" | "warning" | "outline";
  readonly statusLabel: string;
  readonly errorText: string | null;
}

export function presentQueueItem(
  item: ClipperOfflineQueueItem,
  t: ClipperTranslateFn,
): QueueItemPresentation {
  const isDead = item.status === "dead_letter" || item.status === "evicted";
  const isRetryWait = item.status === "retry_wait";
  let badgeVariant: QueueItemPresentation["badgeVariant"] = "outline";
  let statusLabel = t("clipper.offlineStatusPending");
  if (isDead) {
    badgeVariant = "destructive";
    statusLabel = t("clipper.offlineStatusDeadLetter");
  } else if (isRetryWait) {
    badgeVariant = "warning";
    statusLabel = t("clipper.offlineStatusRetryWait", { attempts: item.attempts });
  }
  return {
    isDead,
    badgeVariant,
    statusLabel,
    errorText: formatQueueItemErrorText(item),
  };
}

export function formatSummaryAsCallout(summary: string): string {
  const cleaned = summary.trim();
  if (!cleaned) return "";
  if (cleaned.startsWith("> [!")) return cleaned;
  return `> [!NOTE]\n${formatMarkdownBlockquote(cleaned)}`;
}

export function getHighlightColorLabel(t: ClipperTranslateFn, color: CommentColor): string {
  return t(findCatalogOption(HIGHLIGHT_COLORS, color).labelKey);
}

export function getAdeHostLabel(t: ClipperTranslateFn, kind: AdeKind): string {
  if (isNeutralHostKind(kind)) return t("clipper.adeAny");
  return formatHostDisplayName(kind, t("clipper.adeAny"));
}

const THREAD_STATUS_KEYS = {
  queued: "common.statusQueued",
  running: "common.statusRunning",
  waiting_input: "common.statusWaitingInput",
  completed: "common.statusCompleted",
  failed: "common.statusFailed",
  archived: "common.statusArchived",
  canceled: "clipper.adeStatusCanceled",
  expired: "clipper.adeStatusExpired",
} as const satisfies Record<AdeThreadStatus, string>;

export function getThreadStatusLabel(t: ClipperTranslateFn, status: AdeThreadStatus): string {
  return t(THREAD_STATUS_KEYS[status]);
}

function openClipperExternalUrl(url: string): void {
  const ext = getWebExt();
  if (ext?.tabs?.create) {
    void ext.tabs.create({ url });
  } else if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function openDocInInkadeTab(
  settings: Pick<ClipperSettings, "serverUrl" | "webAppUrl">,
  docId: string,
): void {
  openClipperExternalUrl(resolveWebAppDocUrl(settings, docId));
}

export function openClipperOptionsPage(section?: string): void {
  const ext = getWebExt();
  if (section && ext?.runtime?.getURL && ext?.tabs?.create) {
    const url = `${ext.runtime.getURL("options.html")}#${encodeURIComponent(section)}`;
    void ext.tabs.create({ url });
    return;
  }
  if (ext?.runtime?.openOptionsPage) {
    void ext.runtime.openOptionsPage();
    return;
  }
  if (typeof window !== "undefined") {
    const hash = section ? `#${encodeURIComponent(section)}` : "";
    window.open(`options.html${hash}`, "_blank", "noopener,noreferrer");
  }
}

export async function launchClipperPairingFlow(options: {
  readonly serverUrl: string;
  readonly webAppUrl: string;
  readonly probeLocal?: boolean | undefined;
}): Promise<void> {
  const explicitServer = normalizeServerUrl(options.serverUrl);
  let targetServer = explicitServer || DEFAULT_CLIPPER_SETTINGS.serverUrl;
  if (
    options.probeLocal &&
    (!explicitServer || explicitServer === DEFAULT_CLIPPER_SETTINGS.serverUrl)
  ) {
    const probed = await probeLocalInkadeServers();
    if (probed) {
      targetServer = probed.serverUrl;
    }
  }
  const baseWeb = resolveWebAppBaseUrl({
    serverUrl: targetServer,
    webAppUrl: normalizeServerUrl(options.webAppUrl),
  });
  const nonce = generateNonce();
  let expectedOrigin = "";
  try {
    expectedOrigin = new URL(baseWeb).origin;
  } catch {
    expectedOrigin = "";
  }
  await savePendingPairingSession({
    nonce,
    expectedOrigin,
    createdAt: Date.now(),
  });
  const pairUrl = `${baseWeb}/clipper/pair?nonce=${encodeURIComponent(nonce)}&serverUrl=${encodeURIComponent(targetServer)}`;
  openClipperExternalUrl(pairUrl);
}
