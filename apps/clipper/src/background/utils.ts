import {
  safeDomain,
  type ExtractedArticle,
  type PageExtractionBundle,
} from "@inkade/clipper-core/utils";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { ClipLookupResult, ClipperTemplate } from "@inkade/core/clipper-lite";
import { initInkadeI18n, t } from "@inkade/i18n/clipper";
import { createClipperSdkClient } from "../core/connection.ts";
import { withOfflineFallback } from "../core/offline-fallback.ts";
import type { ClipperQueueSnapshot } from "../core/offline-queue/snapshot.ts";
import {
  getOfflineQueueBadgeCount,
  updateOfflineBadge,
} from "../core/offline-queue-policy.ts";
import {
  flushOfflineQueue,
  type EnqueueOfflineActionInput,
} from "../core/offline-queue.ts";
import {
  CLIPPER_MESSAGES,
  type BackgroundQueuedActionReply,
  type SendRuntimeResponse,
} from "../shared/runtime-protocol.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { loadClipperSettings } from "../shared/storage/settings.ts";
import { loadStoredClipperTemplates } from "../shared/storage/templates.ts";
import type { ClipperSettings } from "../shared/storage/types.ts";
import {
  formatErrorMessage,
  formatRedactedDiagnostic,
  getWebExt,
  sendMessageEnsuringScript,
} from "../shared/webext.ts";
import { SEMANTIC_BADGE_ERROR, SEMANTIC_BADGE_SUCCESS } from "./types.ts";

const pendingBackgroundTasks = new Set<Promise<void>>();

/** Loads persisted clipper settings and applies their locale to `@inkade/i18n`. */
export async function loadSettingsWithI18n(): Promise<ClipperSettings> {
  const settings = await loadClipperSettings();
  initInkadeI18n(settings.locale);
  return settings;
}

export function broadcastClipperStateChanged(payload: {
  readonly tabId?: number | undefined;
  readonly url?: string | undefined;
  readonly documentId?: string | undefined;
  readonly reason: string;
}): void {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) return;
  try {
    void Promise.resolve(
      ext.runtime.sendMessage({
        type: CLIPPER_MESSAGES.clipperStateChanged,
        ...payload,
      }),
    ).catch(() => { /* content script may not be injected on this tab */ });
  } catch (err) {
    console.debug("[Inkade Clipper] clipper state broadcast skipped (no listener):", payload.reason, err);
  }
}

export async function updateTabClipBadge(
  tabId: number | undefined,
  lookup: Pick<ClipLookupResult, "found" | "comments"> | null,
): Promise<void> {
  const ext = getWebExt();
  if (!ext?.action || tabId === undefined) return;
  try {
    const queue = await loadOfflineQueueItems();
    const badgeCount = getOfflineQueueBadgeCount(queue);
    if (badgeCount > 0) {
      await updateOfflineBadge(badgeCount);
      return;
    }
    if (!lookup?.found) {
      await ext.action.setBadgeText({ text: "", tabId });
      return;
    }
    const text = lookup.comments.length > 0 ? String(lookup.comments.length) : "✓";
    await ext.action.setBadgeBackgroundColor({ color: SEMANTIC_BADGE_SUCCESS, tabId });
    await ext.action.setBadgeText({ text, tabId });
  } catch (err) {
    console.warn("[Inkade Clipper] failed to update tab clip badge:", tabId, err);
  }
}

export async function tryFlushOfflineQueue(): Promise<void> {
  const settings = await loadClipperSettings();
  const pending = await loadOfflineQueueItems();
  const badgeCount = getOfflineQueueBadgeCount(pending);
  if (badgeCount === 0) {
    await updateOfflineBadge(0);
    return;
  }
  await updateOfflineBadge(badgeCount);
  if (!settings.serverUrl || !settings.token) return;
  try {
    const client = createClipperSdkClient(settings);
    await flushOfflineQueue(client);
  } catch (err) {
    console.warn("[Inkade Clipper] offline queue flush failed; items retained for retry:", err);
  }
}

export function trackBackgroundTask(promise: Promise<unknown>): void {
  const tracked = promise.then(
    () => undefined,
    (err) => {
      console.warn("[Inkade Clipper] Background task failed:", err);
    },
  );
  pendingBackgroundTasks.add(tracked);
  void tracked.finally(() => {
    pendingBackgroundTasks.delete(tracked);
  });
}

/**
 * Waits until every tracked background task (including tasks spawned while waiting) has settled.
 * Message handlers keep their `sendResponse` channel open until this resolves so MV3 cannot
 * terminate the worker in the middle of image mirroring / asset uploads.
 */
export async function awaitTrackedBackgroundTasks(): Promise<void> {
  while (pendingBackgroundTasks.size > 0) {
    await Promise.allSettled([...pendingBackgroundTasks]);
  }
}

const TRANSIENT_BADGE_RESTORE_DELAY_MS = 3000;
const BADGE_RESTORE_ALARM_PREFIX = "inkade-badge-restore:";

interface PendingBadgeRestore {
  readonly tabId: number | undefined;
  readonly restoreLookup: Pick<ClipLookupResult, "found" | "comments"> | null | undefined;
}

const pendingBadgeRestores = new Map<string, PendingBadgeRestore>();

function badgeRestoreAlarmName(tabId: number | undefined): string {
  return `${BADGE_RESTORE_ALARM_PREFIX}${tabId === undefined ? "global" : String(tabId)}`;
}

function parseBadgeRestoreTabId(name: string): number | undefined {
  if (!name.startsWith(BADGE_RESTORE_ALARM_PREFIX)) return undefined;
  const suffix = name.slice(BADGE_RESTORE_ALARM_PREFIX.length);
  if (suffix === "global") return undefined;
  const parsed = Number.parseInt(suffix, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

async function restoreTransientBadge(
  tabId: number | undefined,
  restoreLookup: Pick<ClipLookupResult, "found" | "comments"> | null | undefined,
): Promise<void> {
  const ext = getWebExt();
  try {
    if (tabId !== undefined && restoreLookup) {
      await updateTabClipBadge(tabId, restoreLookup);
      return;
    }
    await ext?.action?.setBadgeText({
      text: "",
      ...(tabId !== undefined ? { tabId } : {}),
    });
  } catch (err) {
    console.warn(
      "[Inkade Clipper] failed to restore transient tab badge:",
      tabId,
      formatRedactedDiagnostic(err),
    );
  }
}

/** Completes a transient badge restore triggered by a `chrome.alarms` wake or timer fallback. */
export async function handleBadgeRestoreAlarm(name: string): Promise<void> {
  const pending = pendingBadgeRestores.get(name);
  pendingBadgeRestores.delete(name);
  const ext = getWebExt();
  try {
    await ext?.alarms?.clear?.(name);
  } catch (err) {
    console.warn(
      "[Inkade Clipper] failed to clear badge restore alarm:",
      name,
      formatRedactedDiagnostic(err),
    );
  }
  if (pending) {
    await restoreTransientBadge(pending.tabId, pending.restoreLookup);
    return;
  }
  const tabId = parseBadgeRestoreTabId(name);
  if (tabId !== undefined) {
    await updateTabClipBadge(tabId, null);
  }
}

function scheduleFallbackBadgeRestore(name: string): void {
  setTimeout(() => {
    void handleBadgeRestoreAlarm(name);
  }, TRANSIENT_BADGE_RESTORE_DELAY_MS);
}

function scheduleTransientBadgeRestore(
  tabId: number | undefined,
  restoreLookup: Pick<ClipLookupResult, "found" | "comments"> | null | undefined,
): void {
  const name = badgeRestoreAlarmName(tabId);
  pendingBadgeRestores.set(name, { tabId, restoreLookup });
  const ext = getWebExt();
  if (ext?.alarms?.create) {
    try {
      const creation = ext.alarms.create(name, {
        when: Date.now() + TRANSIENT_BADGE_RESTORE_DELAY_MS,
      });
      if (creation && typeof creation.then === "function") {
        void creation.then(
          () => undefined,
          (err) => {
            console.warn("[Inkade Clipper] alarms.create failed; using badge timer fallback:", err);
            scheduleFallbackBadgeRestore(name);
          },
        );
      }
      return;
    } catch (err) {
      console.warn(
        "[Inkade Clipper] alarms.create threw; using badge timer fallback:",
        formatRedactedDiagnostic(err),
      );
    }
  }
  scheduleFallbackBadgeRestore(name);
}

export async function setTransientBadge(
  tabId: number | undefined,
  text: string,
  color: string,
  restoreLookup?: Pick<ClipLookupResult, "found" | "comments"> | null,
): Promise<void> {
  const ext = getWebExt();
  if (!ext?.action) return;
  try {
    await ext.action.setBadgeBackgroundColor({
      color,
      ...(tabId !== undefined ? { tabId } : {}),
    });
    await ext.action.setBadgeText({ text, ...(tabId !== undefined ? { tabId } : {}) });
    scheduleTransientBadgeRestore(tabId, restoreLookup);
  } catch (err) {
    console.warn("[Inkade Clipper] failed to set transient tab badge:", tabId, err);
  }
}

export async function ensureScriptInjected(tabId: number, file: string): Promise<boolean> {
  const ext = getWebExt();
  if (!ext?.scripting) return false;
  try {
    await ext.scripting.executeScript({
      target: { tabId },
      files: [file],
    });
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

export async function notifyTabToast(
  tabId: number | undefined,
  kind: "info" | "success" | "error",
  text: string,
  openUrl?: string,
): Promise<void> {
  if (!tabId) return;
  await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
    type: CLIPPER_MESSAGES.showToast,
    kind,
    text,
    openUrl,
  });
}

export async function extractBundleFromTab(
  tabId: number,
  usePointerTarget = false,
): Promise<PageExtractionBundle | null> {
  return sendMessageEnsuringScript<PageExtractionBundle>(tabId, "content-extractor.js", {
    type: CLIPPER_MESSAGES.extractBundle,
    usePointerTarget,
  });
}

export function buildSelectionFallbackArticle(
  url: string,
  title: string,
  selectionMarkdown: string,
): ExtractedArticle {
  const domain = safeDomain(url);
  const body = `${selectionMarkdown.trim()}\n\n---\nSource: [${url}](${url})`;
  return {
    url,
    title: title.trim() || url,
    markdown: body,
    excerpt: selectionMarkdown.trim().slice(0, 180),
    htmlSnapshot: "",
    cleanHtml: "",
    imageUrls: [],
    meta: { domain },
    variables: {},
    extractor: "extension-selection",
  };
}

export async function loadActiveTemplates(): Promise<readonly ClipperTemplate[]> {
  const stored = await loadStoredClipperTemplates();
  return stored && stored.length > 0 ? stored : BUILTIN_CLIPPER_TEMPLATES;
}

export function formatClipSuccessMessage(
  res: {
    readonly dailyOnly: boolean;
    readonly mirrorPending: boolean;
    readonly mirroredImages: number;
  },
  docTitle: string,
): string {
  if (res.dailyOnly) {
    return t("desktop.captureSuccessDaily");
  }
  if (res.mirrorPending) {
    return t("clipper.clipSuccessAsync", { title: docTitle });
  }
  return t("clipper.clipSuccess", {
    title: docTitle,
    images: res.mirroredImages,
  });
}

export type BackgroundSyncDelivery =
  | {
      readonly mode: "toast";
      readonly tabId: number | undefined;
      readonly errorKey: "clipper.clipFailed" | "clipper.highlightFailed";
    }
  | {
      readonly mode: "reply";
      readonly sendResponse: SendRuntimeResponse;
    };

/** Unified execution skeleton for background sync actions with offline-fallback and error reporting. */
export async function runBackgroundSyncAction(options: {
  readonly delivery: BackgroundSyncDelivery;
  readonly offlineAction?: EnqueueOfflineActionInput | undefined;
  readonly queuedMessage?: string | undefined;
  readonly run: () => Promise<void>;
}): Promise<void> {
  const { delivery, offlineAction, queuedMessage, run } = options;
  try {
    if (offlineAction) {
      await withOfflineFallback(
        run,
        offlineAction,
        (message, snapshot: ClipperQueueSnapshot | null, authRequired: boolean) => {
          const finalMessage = authRequired
            ? t("clipper.clipQueuedAuthRequired", { title: offlineAction.label })
            : message;
          if (delivery.mode === "toast") {
            return notifyTabToast(delivery.tabId, authRequired ? "error" : "info", finalMessage);
          }
          const reply: BackgroundQueuedActionReply = {
            ok: true,
            queued: true,
            message: finalMessage,
            ...(authRequired ? { authRequired: true } : {}),
            ...(snapshot === null ? {} : { snapshot }),
          };
          delivery.sendResponse(reply);
          return;
        },
        queuedMessage ?? t("clipper.clipQueuedOffline", { title: offlineAction.label }),
      );
      return;
    }
    await run();
  } catch (err) {
    const error = formatErrorMessage(err);
    if (delivery.mode === "toast") {
      await setTransientBadge(delivery.tabId, "!", SEMANTIC_BADGE_ERROR);
      await notifyTabToast(delivery.tabId, "error", t(delivery.errorKey, { error }));
      return;
    }
    delivery.sendResponse({ ok: false, error });
  }
}
