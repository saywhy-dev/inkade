import { normalizeBaseUrl } from "@inkade/core";
import type { ProtocolMismatchSignal } from "./session-connectivity-store.ts";
import { readStorageJson, removeStorageKey, writeStorageJson } from "./storage.ts";

export const PROTOCOL_MISMATCH_FLAG_PREFIX = "inkade:protocol-mismatch-blocked:v1:";

interface StoredProtocolMismatchFlag {
  readonly blocked: true;
  readonly reason: string | null;
  readonly updatedAt: string;
}

function defaultStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

export function getProtocolMismatchFlagKey(serverUrl: string): string {
  return `${PROTOCOL_MISMATCH_FLAG_PREFIX}${normalizeBaseUrl(serverUrl)}`;
}

export function readProtocolMismatchFlag(
  serverUrl: string,
  storage: Storage | undefined = defaultStorage(),
): boolean {
  const parsed = readStorageJson(
    storage,
    getProtocolMismatchFlagKey(serverUrl),
  );
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    "blocked" in parsed &&
    parsed.blocked === true
  );
}

export function writeProtocolMismatchFlag(
  serverUrl: string,
  signal: Pick<ProtocolMismatchSignal, "blocked" | "reason">,
  storage: Storage | undefined = defaultStorage(),
): void {
  const key = getProtocolMismatchFlagKey(serverUrl);
  if (!signal.blocked) {
    removeStorageKey(storage, key);
    return;
  }
  const payload: StoredProtocolMismatchFlag = {
    blocked: true,
    reason: signal.reason,
    updatedAt: new Date().toISOString(),
  };
  writeStorageJson(storage, key, payload);
}
