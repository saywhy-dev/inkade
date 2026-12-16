import {
  applyClipperConnectionChange,
  deleteClipperQuarantineSlot,
  exportClipperQuarantineSlot,
  listClipperQuarantineSlots,
  readClipperQueueSnapshot,
  recoverClipperQuarantineSlot,
} from "../../core/connection-gate.ts";
import type {
  CLIPPER_MESSAGES,
  ClipperBackgroundMessage,
  SendRuntimeResponse,
} from "../../shared/runtime-protocol.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import { broadcastClipperStateChanged } from "../utils.ts";

/**
 * Background single writer for connection/token/server URL changes.
 *
 * The options page never writes the connection itself: it sends this message, and the gate runs
 * the pre-flight snapshot, identity assessment, quarantine/migrate decision and the settings write
 * inside one serialized critical section.
 */
export function handleConnectionChangeMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.connectionChange }>,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (typeof msg.serverUrl !== "string" || typeof msg.token !== "string") return false;
  void (async () => {
    try {
      const result = await applyClipperConnectionChange({
        serverUrl: msg.serverUrl,
        ...(msg.webAppUrl === undefined ? {} : { webAppUrl: msg.webAppUrl }),
        token: msg.token,
        ...(msg.disposition === undefined ? {} : { disposition: msg.disposition }),
      });
      if (!result.ok) {
        sendResponse(result);
        return;
      }
      const snapshot = await readClipperQueueSnapshot();
      if (result.status === "applied" || result.status === "unchanged") {
        broadcastClipperStateChanged({ reason: "connection-changed" });
      }
      sendResponse({ ...result, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

/**
 * Read-only queue projection for UI surfaces. Routed through the background single writer so every
 * surface projects the same revisioned, scope-filtered snapshot (P2-23) instead of reading the raw
 * queue key.
 */
export function handleOfflineQueueSnapshotMessage(sendResponse: SendRuntimeResponse): boolean {
  void (async () => {
    try {
      sendResponse({ ok: true, ...(await readClipperQueueSnapshot()) });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

function hasScopeKey(msg: { readonly scopeKey?: unknown }): boolean {
  return typeof msg.scopeKey === "string" && msg.scopeKey.trim().length > 0;
}

/** Redacted slot inventory projected through the same authoritative queue snapshot as the UI. */
export function handleQuarantineListMessage(sendResponse: SendRuntimeResponse): boolean {
  void (async () => {
    try {
      const result = await listClipperQuarantineSlots();
      sendResponse({ ok: true, ...result });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleQuarantineExportMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.quarantineExport }>,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!hasScopeKey(msg)) {
    sendResponse({ ok: false, error: "invalid-scope-key" });
    return false;
  }
  void (async () => {
    try {
      sendResponse({ ok: true, backup: await exportClipperQuarantineSlot(msg.scopeKey) });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleQuarantineDeleteMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.quarantineDelete }>,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!hasScopeKey(msg)) {
    sendResponse({ ok: false, error: "invalid-scope-key" });
    return false;
  }
  void (async () => {
    try {
      const result = await deleteClipperQuarantineSlot(msg.scopeKey);
      if (result.deleted) broadcastClipperStateChanged({ reason: "quarantine-deleted" });
      sendResponse({ ok: true, ...result });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleQuarantineRecoverMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.quarantineRecover }>,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!hasScopeKey(msg)) {
    sendResponse({ ok: false, error: "invalid-scope-key" });
    return false;
  }
  void (async () => {
    try {
      const result = await recoverClipperQuarantineSlot(msg.scopeKey);
      const snapshot = await readClipperQueueSnapshot();
      if (result.ok) broadcastClipperStateChanged({ reason: "quarantine-recovered" });
      sendResponse({ ...result, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}
