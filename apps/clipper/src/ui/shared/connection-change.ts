import { todayLocalDateString } from "@inkade/core";
import { saveBlob } from "@inkade/ui/primitives";
import type {
  ClipperConnectionChangeResult,
  ClipperConnectionDisposition,
  ClipperScopeBackup,
} from "../../core/connection-gate.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { getWebExt } from "../../shared/webext.ts";

/**
 * Sentinel thrown when the background service worker is unreachable. The options UI must never
 * fall back to writing the connection locally: doing so would bypass the single-writer gate and
 * could clear the previous scope's queued clips without a pre-flight.
 */
export const CLIPPER_CONNECTION_GATE_UNAVAILABLE = "clipper-connection-gate-unavailable";

export interface ClipperConnectionChangeInput {
  readonly serverUrl: string;
  readonly webAppUrl?: string | undefined;
  readonly token: string;
  readonly disposition: ClipperConnectionDisposition;
}

export async function requestClipperConnectionChange(
  input: ClipperConnectionChangeInput,
): Promise<ClipperConnectionChangeResult> {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) throw new Error(CLIPPER_CONNECTION_GATE_UNAVAILABLE);
  const result = await ext.runtime.sendMessage<ClipperConnectionChangeResult>({
    type: CLIPPER_MESSAGES.connectionChange,
    serverUrl: input.serverUrl,
    ...(input.webAppUrl === undefined ? {} : { webAppUrl: input.webAppUrl }),
    token: input.token,
    disposition: input.disposition,
  });
  if (!result) throw new Error(CLIPPER_CONNECTION_GATE_UNAVAILABLE);
  return result;
}

/**
 * Downloads the verifiable JSON backup of a sealed scope so a user can keep proof of their unsent
 * clips before explicitly discarding them.
 */
export function downloadClipperScopeBackup(backup: ClipperScopeBackup): void {
  const json = JSON.stringify(backup, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const scopeSlug = (backup.scopeKey ?? "unconfigured")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  saveBlob(blob, `inkade-clipper-backup-${scopeSlug}-${todayLocalDateString()}.json`);
}
