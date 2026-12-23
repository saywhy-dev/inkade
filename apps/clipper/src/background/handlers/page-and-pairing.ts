import { t } from "@inkade/i18n/clipper";
import {
  createClipperSdkClient,
  lookupClipState,
  resolveClipperConnection,
} from "../../core/connection.ts";
import { applyClipperConnectionChange } from "../../core/connection-gate.ts";
import { stripSensitiveUrlQuery } from "../../core/lookup-url.ts";
import {
  CLIPPER_MESSAGES,
  type ClipperBackgroundMessage,
  type SendRuntimeResponse,
  type TabUiTriggerMessageType,
} from "../../shared/runtime-protocol.ts";
import {
  clearPendingPairingSession,
  loadPendingPairingSession,
} from "../../shared/storage/pairing.ts";
import {
  loadClipperSettings,
  normalizeServerUrl,
  resolveWebAppDocUrl,
} from "../../shared/storage/settings.ts";
import { computeClipperConnectionScopeKey } from "../../shared/storage/scope.ts";
import { saveCachedClipperIdentity } from "../../shared/storage/identity.ts";
import {
  formatErrorMessage,
  getWebExt,
  isRestrictedTabUrl,
  sendMessageEnsuringScript,
} from "../../shared/webext.ts";
import { SEMANTIC_BADGE_ERROR } from "../types.ts";
import {
  awaitTrackedBackgroundTasks,
  broadcastClipperStateChanged,
  ensureScriptInjected,
  loadSettingsWithI18n,
  notifyTabToast,
  setTransientBadge,
  trackBackgroundTask,
  tryFlushOfflineQueue,
  updateTabClipBadge,
} from "../utils.ts";

export async function dispatchUiTriggerToTab(
  tabId: number | undefined,
  messageType: TabUiTriggerMessageType,
): Promise<void> {
  if (!tabId) {
    await setTransientBadge(undefined, "!", SEMANTIC_BADGE_ERROR);
    return;
  }
  const ext = getWebExt();
  if (!ext?.tabs) return;
  await loadSettingsWithI18n();
  await ensureScriptInjected(tabId, "content-extractor.js");
  await ensureScriptInjected(tabId, "content-page-ui.js");
  try {
    await ext.tabs.sendMessage(tabId, { type: messageType });
  } catch (err) {
    console.warn("[Inkade Clipper] failed to dispatch UI trigger to tab:", tabId, messageType, err);
    await setTransientBadge(tabId, "!", SEMANTIC_BADGE_ERROR);
    await notifyTabToast(tabId, "error", t("clipper.clipExtractFailedToast"));
  }
}

export async function handlePageReady(tabId: number | undefined, pageUrl: string): Promise<void> {
  if (!tabId || isRestrictedTabUrl(pageUrl)) return;
  trackBackgroundTask(tryFlushOfflineQueue());
  const settings = await loadClipperSettings();
  if (!settings.serverUrl || !settings.token) return;

  const ext = getWebExt();

  // Automatic background lookups are opt-in (highlight auto-restore). Without it there is no
  // user-visible reason to report every visited page to the server on each navigation; the
  // popup and side panel look up on demand when the user actually opens them.
  if (!settings.autoRestoreHighlights) {
    if (settings.showFloatingToolbar) {
      await ensureScriptInjected(tabId, "content-page-ui.js");
    }
    return;
  }

  // Never transmit URL fragments or one-time/session secrets (reset tokens, OAuth code/state,
  // signed-URL signatures, API keys) that pages routinely keep in the query string.
  const lookupUrl = stripSensitiveUrlQuery(pageUrl);
  if (!lookupUrl) return;

  try {
    const client = createClipperSdkClient(settings);
    const lookup = await lookupClipState(client, lookupUrl);
    await updateTabClipBadge(tabId, lookup);

    if (lookup.comments.length > 0) {
      await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
        type: CLIPPER_MESSAGES.renderHighlights,
        documentId: lookup.document?.id,
        comments: lookup.comments,
      });
    } else {
      await ext?.tabs
        ?.sendMessage(tabId, {
          type: CLIPPER_MESSAGES.renderHighlights,
          documentId: lookup.document?.id,
          comments: [],
        })
        .catch(() => { /* tab may have navigated or closed before message landed */ });
      if (settings.showFloatingToolbar) {
        await ensureScriptInjected(tabId, "content-page-ui.js");
      }
    }
  } catch (err) {
    console.debug("[Inkade Clipper] page-ready lookup skipped (server offline?):", lookupUrl, err);
  }
}

export function handlePageReadyMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.pageReady }>,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.url) return false;
  void (async () => {
    let ok = true;
    try {
      await handlePageReady(senderTabId, msg.url);
    } catch {
      ok = false;
    }
    await awaitTrackedBackgroundTasks();
    sendResponse({ ok });
  })();
  return true;
}

export function handleSelectionChangedMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.selectionChanged }
  >,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  const ext = getWebExt();
  try {
    void Promise.resolve(
      ext?.runtime?.sendMessage?.({
        type: CLIPPER_MESSAGES.selectionChanged,
        tabId: senderTabId,
        selection: msg.selection ?? null,
        selectionMarkdown: msg.selectionMarkdown ?? "",
      }),
    ).catch(() => { /* active tab may not host a clipper content script */ });
  } catch (err) {
    console.warn("[Inkade Clipper] failed to forward selection-changed message:", senderTabId, err);
  }
  sendResponse({ ok: true });
  return true;
}

export function handleUiOpenDocMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.uiOpenDoc }>,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.documentId) return false;
  const ext = getWebExt();
  void loadClipperSettings()
    .then((settings) => {
      const url = resolveWebAppDocUrl(settings, msg.documentId);
      if (!url) {
        sendResponse({ ok: false });
        return;
      }
      void ext?.tabs?.create?.({ url });
      sendResponse({ ok: true });
    })
    .catch(() => {
      sendResponse({ ok: false });
    });
  return true;
}

export function handleUiExtractForReaderMessage(
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!senderTabId) {
    sendResponse({ ok: false, error: "Missing active tab" });
    return false;
  }
  void (async () => {
    try {
      const bundle = await sendMessageEnsuringScript<{ readonly article?: unknown } | null>(
        senderTabId,
        "content-extractor.js",
        { type: CLIPPER_MESSAGES.extractBundle },
      );
      if (!bundle?.article) {
        sendResponse({ ok: false, error: "Unable to extract readable content" });
        return;
      }
      sendResponse({ ok: true, article: bundle.article });
    } catch (error) {
      sendResponse({ ok: false, error: formatErrorMessage(error) });
    }
  })();
  return true;
}

export function handleCompletePairingMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.completePairing }
  >,
  senderTabUrl: string | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  void (async () => {
    try {
      const session = await loadPendingPairingSession();
      const settings = await loadSettingsWithI18n();

      if (!session || !msg.nonce || session.nonce !== msg.nonce) {
        sendResponse({ ok: false, error: t("clipper.pairingSessionInvalid") });
        return;
      }

      if (session.expectedOrigin) {
        // A pending session pinned an origin: a missing sender URL must fail closed.
        if (!senderTabUrl) {
          sendResponse({ ok: false, error: t("clipper.pairingOriginMismatch") });
          return;
        }
        try {
          const senderOrigin = new URL(senderTabUrl).origin;
          if (senderOrigin !== session.expectedOrigin) {
            sendResponse({ ok: false, error: t("clipper.pairingOriginMismatch") });
            return;
          }
        } catch {
          sendResponse({ ok: false, error: t("clipper.pairingOriginMismatch") });
          return;
        }
      }

      const cleanServer = normalizeServerUrl(msg.serverUrl ?? "");
      const rawWebAppUrl = (msg.webAppUrl ?? "").trim();
      const cleanWeb = normalizeServerUrl(rawWebAppUrl);
      const cleanToken = (msg.token ?? "").trim();
      if (!cleanServer || !cleanToken || (rawWebAppUrl.length > 0 && !cleanWeb)) {
        sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
        return;
      }

      const client = createClipperSdkClient({ serverUrl: cleanServer, token: cleanToken });
      const conn = await resolveClipperConnection(client);
      // Pairing is an explicit re-connection initiated from the web app. It must never silently
      // discard the previous connection's unsent clips: the gate seals them in their own scope
      // (recoverable by re-pairing that exact connection) unless nothing is pending.
      const change = await applyClipperConnectionChange({
        serverUrl: cleanServer,
        webAppUrl: cleanWeb,
        token: cleanToken,
        settingsPatch: { defaultSpaceId: settings.defaultSpaceId || conn.defaultSpaceId },
        disposition: "archive",
      });
      if (!change.ok) {
        sendResponse({
          ok: false,
          error: t("clipper.connectionChangeFailed", { error: change.error }),
        });
        return;
      }
      if (change.status !== "applied" && change.status !== "unchanged") {
        sendResponse({ ok: false, error: t("clipper.connectionChangeRequiresDecision") });
        return;
      }
      await saveCachedClipperIdentity({
        scopeKey: computeClipperConnectionScopeKey(cleanServer, cleanToken),
        serverUrl: cleanServer,
        workspaceId: conn.workspaceId,
        userId: conn.userId,
        principalKind: conn.principalKind,
        tokenId: conn.tokenId,
        permission: conn.scopeSummary.permission,
        verifiedAt: new Date().toISOString(),
      });
      await clearPendingPairingSession();
      broadcastClipperStateChanged({ reason: "pairing-completed" });
      sendResponse({
        ok: true,
        tokenName: conn.tokenName,
        spacesCount: conn.visibleSpaces.length,
        affectedQueueCount:
          change.status === "applied" ? (change.affected?.total ?? 0) : 0,
        restoredQueueCount: change.restored?.queue ?? 0,
      });
    } catch (err) {
      sendResponse({
        ok: false,
        error: formatErrorMessage(err),
      });
    }
  })();
  return true;
}
