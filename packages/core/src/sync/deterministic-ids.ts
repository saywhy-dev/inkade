import { monotonicFactory } from "ulidx";
import {
  asOutlineNodeId,
  isPrefixedId,
  type BrandedId,
  type IdPrefix,
  type OutlineNodeId,
} from "../ids-pure.ts";
import { LOCAL_SYNC_STORAGE_VERSION } from "../protocol-lite.ts";
import { sha256Hex } from "./hash.ts";

export const REST_CANONICAL_ID_SUFFIX_LENGTH = 12 as const;
export const MIN_CLIENT_DETERMINISTIC_SUFFIX_LENGTH = 16 as const;

const BUILTIN_SEED_SPACE_IDS = new Set<string>([
  "spc_daily",
  "spc_inbox",
  "spc_research",
  "spc_projects",
]);

const prngBuf = new Uint32Array(1);
let fallbackPrngState = 0x9e3779b9;

function readRandomUnitFloat(): number {
  const cryptoObj = (
    globalThis as {
      readonly crypto?: { readonly getRandomValues?: (array: Uint32Array) => Uint32Array };
    }
  ).crypto;
  const getRandomValues = cryptoObj?.getRandomValues;
  if (typeof getRandomValues === "function") {
    getRandomValues.call(cryptoObj, prngBuf);
    return (prngBuf.at(0) ?? 0) / 0x1_0000_0000;
  }
  // Deterministic xorshift32 fallback when `crypto.getRandomValues` is unavailable
  // (e.g. unpolyfilled Hermes): no `Date.now()` / `Math.random()` entropy, so identical
  // call sequences produce identical output across devices and runtimes.
  fallbackPrngState ^= fallbackPrngState << 13;
  fallbackPrngState ^= fallbackPrngState >>> 17;
  fallbackPrngState ^= fallbackPrngState << 5;
  return (fallbackPrngState >>> 0) / 0x1_0000_0000;
}

let nextMonotonicUlidFn: ((seedTime?: number) => string) | null = null;

function getNextMonotonicUlid(): (seedTime?: number) => string {
  if (nextMonotonicUlidFn === null) {
    nextMonotonicUlidFn = monotonicFactory(readRandomUnitFloat);
  }
  return nextMonotonicUlidFn;
}

/**
 * Returns `true` for the four canonical seeded Inkade workspace spaces (`spc_daily`,
 * `spc_inbox`, `spc_research`, `spc_projects`) synced during workspace migrations.
 */
export function isBuiltinSeedSpaceId(value: string | null | undefined): boolean {
  return typeof value === "string" && BUILTIN_SEED_SPACE_IDS.has(value);
}

/**
 * Creates a client-generated deterministic prefixed entity ID using a monotonic 26-char ULID.
 * Safe for offline entity creation with zero temp-ID remapping required.
 */
export function createClientDeterministicId<P extends IdPrefix>(prefix: P): BrandedId<P> {
  return `${prefix}_${getNextMonotonicUlid()()}` as BrandedId<P>;
}

/**
 * Validates that an entity ID submitted by a sync client for a `create` mutation carries
 * the canonical prefix and either a 12-char REST nanoid suffix (created via REST / Mode C)
 * or at least 16 suffix characters (26-char ULID or deterministic hash), rejecting short,
 * guessable, or malformed IDs.
 */
export function isClientDeterministicId<P extends IdPrefix>(
  prefix: P,
  value: unknown,
): value is BrandedId<P> {
  if (!isPrefixedId(prefix, value)) {
    return false;
  }
  const suffix = value.slice(prefix.length + 1);
  return (
    suffix.length === REST_CANONICAL_ID_SUFFIX_LENGTH ||
    suffix.length >= MIN_CLIENT_DETERMINISTIC_SUFFIX_LENGTH
  );
}

/**
 * Generates a cross-device deterministic outline node ID for offline Daily default template
 * rendering so two offline devices rendering the same daily template auto-dedupe on sync.
 */
export function createDailyTemplateNodeId(
  workspaceId: string,
  date: string,
  templateId: string,
  index: number,
): OutlineNodeId {
  if (!workspaceId.trim() || !date.trim() || !templateId.trim()) {
    throw new Error("createDailyTemplateNodeId requires non-empty workspaceId, date and templateId");
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error("createDailyTemplateNodeId requires a non-negative integer index");
  }
  const digest = sha256Hex(`${workspaceId}:${date}:${templateId}:${index}`).slice(0, 20);
  return asOutlineNodeId(`nod_dtpl_${digest}`);
}

/**
 * Derives a stable namespace identifier for physical client database & attachment cache isolation.
 */
export function computeSyncNamespaceId(
  serverIdentity: string,
  workspaceId: string,
  principalId: string,
  storageVersion: number = LOCAL_SYNC_STORAGE_VERSION,
): string {
  if (!serverIdentity.trim() || !workspaceId.trim() || !principalId.trim()) {
    throw new Error("computeSyncNamespaceId requires non-empty serverIdentity, workspaceId and principalId");
  }
  const normalizedIdentity = serverIdentity.trim().toLowerCase().replace(/\/+$/, "");
  return sha256Hex(
    `${normalizedIdentity}|${workspaceId}|${principalId}|v${storageVersion}`,
  ).slice(0, 32);
}
