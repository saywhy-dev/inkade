import { todayLocalDateString } from "@inkade/core";
import { saveBlob } from "@inkade/ui/primitives";
import type {
  ClipperConnectionChangeResult,
  ClipperConnectionDisposition,
  ClipperQuarantineDeleteResult,
  ClipperQuarantineRecoveryResult,
  ClipperQuarantineSlotsResult,
  ClipperQueueSnapshot,
  ClipperScopeBackup,
} from "../../core/connection-gate.ts";
import {
  CLIPPER_MESSAGES,
  type ClipperBackgroundMessage,
} from "../../shared/runtime-protocol.ts";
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

async function sendGateMessage<T>(message: ClipperBackgroundMessage): Promise<T> {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) throw new Error(CLIPPER_CONNECTION_GATE_UNAVAILABLE);
  const result = await ext.runtime.sendMessage<T>(message);
  if (!result) throw new Error(CLIPPER_CONNECTION_GATE_UNAVAILABLE);
  return result;
}

export async function requestClipperConnectionChange(
  input: ClipperConnectionChangeInput,
): Promise<ClipperConnectionChangeResult> {
  return sendGateMessage<ClipperConnectionChangeResult>({
    type: CLIPPER_MESSAGES.connectionChange,
    serverUrl: input.serverUrl,
    ...(input.webAppUrl === undefined ? {} : { webAppUrl: input.webAppUrl }),
    token: input.token,
    disposition: input.disposition,
  });
}

export interface ClipperQuarantineListSuccess extends ClipperQuarantineSlotsResult {
  readonly ok: true;
}

export type ClipperQuarantineListResponse =
  | ClipperQuarantineListSuccess
  | { readonly ok: false; readonly error: string };

export type ClipperQuarantineExportResponse =
  | { readonly ok: true; readonly backup: ClipperScopeBackup | null }
  | { readonly ok: false; readonly error: string };

export type ClipperQuarantineDeleteResponse =
  | ({ readonly ok: true } & ClipperQuarantineDeleteResult)
  | { readonly ok: false; readonly error: string };

export type ClipperQuarantineRecoverResponse =
  | (ClipperQuarantineRecoveryResult & { readonly snapshot: ClipperQueueSnapshot })
  | { readonly ok: false; readonly error: string };

export async function requestClipperQuarantineList(): Promise<ClipperQuarantineListResponse> {
  return sendGateMessage<ClipperQuarantineListResponse>({
    type: CLIPPER_MESSAGES.quarantineList,
  });
}

export async function requestClipperQuarantineExport(
  scopeKey: string,
): Promise<ClipperQuarantineExportResponse> {
  return sendGateMessage<ClipperQuarantineExportResponse>({
    type: CLIPPER_MESSAGES.quarantineExport,
    scopeKey,
  });
}

export async function requestClipperQuarantineDelete(
  scopeKey: string,
): Promise<ClipperQuarantineDeleteResponse> {
  return sendGateMessage<ClipperQuarantineDeleteResponse>({
    type: CLIPPER_MESSAGES.quarantineDelete,
    scopeKey,
  });
}

export async function requestClipperQuarantineRecover(
  scopeKey: string,
): Promise<ClipperQuarantineRecoverResponse> {
  return sendGateMessage<ClipperQuarantineRecoverResponse>({
    type: CLIPPER_MESSAGES.quarantineRecover,
    scopeKey,
  });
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
