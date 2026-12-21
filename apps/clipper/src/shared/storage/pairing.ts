import { ignoreExpectedError } from "@inkade/core/pure";
import {
  CLIPPER_PENDING_PAIRING_KEY,
  getLocalOnlyArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";
import type { PendingPairingSession } from "./types.ts";

const PAIRING_SESSION_TTL_MS = 5 * 60 * 1000;
const PAIRING_CLOCK_SKEW_TOLERANCE_MS = 30 * 1000;

let nonceFallbackSeq = 0;

export function generateNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  nonceFallbackSeq += 1;
  return `pair_${Date.now().toString(36)}_${nonceFallbackSeq.toString(36)}`;
}

function parsePendingPairingSession(
  raw: unknown,
  nowMs: number = Date.now(),
): PendingPairingSession | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<PendingPairingSession>;
  if (typeof obj.nonce !== "string" || !obj.nonce.trim()) return null;
  if (typeof obj.expectedOrigin !== "string") return null;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(obj.expectedOrigin);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
  if (
    (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") ||
    parsedOrigin.origin !== obj.expectedOrigin
  ) {
    return null;
  }
  if (typeof obj.createdAt !== "number" || !Number.isFinite(obj.createdAt)) return null;
  if (obj.createdAt > nowMs + PAIRING_CLOCK_SKEW_TOLERANCE_MS) return null;
  if (nowMs - obj.createdAt > PAIRING_SESSION_TTL_MS) return null;
  return {
    nonce: obj.nonce,
    expectedOrigin: parsedOrigin.origin,
    createdAt: obj.createdAt,
  };
}

export async function savePendingPairingSession(session: PendingPairingSession): Promise<void> {
  await writeStored(getLocalOnlyArea(), CLIPPER_PENDING_PAIRING_KEY, session);
}

export async function loadPendingPairingSession(
  nowMs: number = Date.now(),
): Promise<PendingPairingSession | null> {
  return readStored(
    getLocalOnlyArea(),
    CLIPPER_PENDING_PAIRING_KEY,
    (raw) => parsePendingPairingSession(raw, nowMs),
  );
}

export async function clearPendingPairingSession(): Promise<void> {
  await removeStored(getLocalOnlyArea(), CLIPPER_PENDING_PAIRING_KEY);
}
