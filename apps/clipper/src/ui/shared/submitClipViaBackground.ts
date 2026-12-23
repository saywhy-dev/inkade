import type { ClipperBackgroundMessage } from "../../shared/runtime-protocol.ts";
import { getWebExt } from "../../shared/webext.ts";

/** Minimal shape of a background `sendResponse` acknowledgement. */
export interface BackgroundAck {
  readonly ok: boolean;
  readonly queued?: boolean | undefined;
  readonly message?: string | undefined;
  readonly error?: string | undefined;
}

/**
 * Sends a clipper runtime message and unwraps the background acknowledgement:
 * resolves `null` when no background worker is reachable (caller falls back to
 * the direct SDK path) and throws the reported error otherwise.
 */
export async function submitClipViaBackground<Res extends BackgroundAck>(
  message: ClipperBackgroundMessage,
  fallbackError: string,
): Promise<Res | null> {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) return null;
  const res = await ext.runtime.sendMessage<Res>(message);
  if (res == null) return null;
  if (!res.ok) throw new Error(res.error || fallbackError);
  return res;
}
