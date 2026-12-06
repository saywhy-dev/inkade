import { monotonicFactory } from "ulidx";
import {
  asOutlineNodeId,
  isPrefixedId,
  type BrandedId,
  type IdPrefix,
  type OutlineNodeId,
} from "../ids.ts";
import { sha256Hex } from "./hash.ts";

const nextMonotonicUlid = monotonicFactory();

export const MIN_CLIENT_DETERMINISTIC_SUFFIX_LENGTH = 16 as const;

/**
 * Creates a client-generated deterministic prefixed entity ID using a monotonic 26-char ULID.
 * Safe for offline entity creation with zero temp-ID remapping required.
 */
export function createClientDeterministicId<P extends IdPrefix>(prefix: P): BrandedId<P> {
  return `${prefix}_${nextMonotonicUlid()}` as BrandedId<P>;
}

/**
 * Validates that an entity ID submitted by a sync client for a `create` mutation carries
 * the canonical prefix and at least 16 suffix characters (e.g., 26-char ULID or deterministic hash).
 */
export function isClientDeterministicId<P extends IdPrefix>(
  prefix: P,
  value: unknown,
): value is BrandedId<P> {
  if (!isPrefixedId(prefix, value)) {
    return false;
  }
  const suffix = value.slice(prefix.length + 1);
  return suffix.length >= MIN_CLIENT_DETERMINISTIC_SUFFIX_LENGTH;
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
): string {
  const normalizedIdentity = serverIdentity.trim().toLowerCase().replace(/\/+$/, "");
  return sha256Hex(`${normalizedIdentity}|${workspaceId}|${principalId}`).slice(0, 32);
}
