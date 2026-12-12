import {
  type ClipperQueueSnapshot,
  parseClipperQueueSnapshot,
} from "../../core/offline-queue/snapshot.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { getWebExt } from "../../shared/webext.ts";

/**
 * Asks the background single writer for the authoritative, scope-filtered queue snapshot.
 *
 * UI surfaces project this snapshot verbatim; they never read `CLIPPER_OFFLINE_QUEUE_KEY` and never
 * add to a local counter, so a `chrome.storage.onChanged` re-read and an enqueue acknowledgement
 * always converge on the same number (P2-23).
 *
 * Resolves `null` when no background worker is reachable (headless tests, a torn-down worker).
 */
export async function requestClipperQueueSnapshot(): Promise<ClipperQueueSnapshot | null> {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) return null;
  try {
    const ack = await ext.runtime.sendMessage<unknown>({
      type: CLIPPER_MESSAGES.offlineQueueSnapshot,
    });
    if (!ack || typeof ack !== "object") return null;
    const candidate = ack as { readonly ok?: unknown; readonly snapshot?: unknown };
    if (candidate.ok !== true) return null;
    return parseClipperQueueSnapshot(candidate.snapshot ?? ack);
  } catch {
    // intentional-fallback: the worker may be asleep or the realm may be shutting down; the surface
    // keeps its last projection until the next storage notification.
    return null;
  }
}
