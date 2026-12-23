import {
  ANTI_HOTLINK_CDN_SPECS,
  INKADE_DNR_RULE_BASE_ID,
} from "../shared/extension-manifest-meta.ts";
import { getWebExt, type WebExtDnrRule } from "../shared/webext.ts";
import { isSafeProxyFetchTarget } from "./proxy-fetch-guard.ts";

/**
 * Dedicated MV3 *session* rule id range. Session rules live in their own namespace (separate from
 * the dynamic anti-hotlink rules at `INKADE_DNR_RULE_BASE_ID`), so 42_500+ never collides with
 * them, and every realm (service worker, popup, side panel) draws from the same bounded window.
 */
export const INKADE_SESSION_DNR_RULE_MIN_ID = 42_500;
export const INKADE_SESSION_DNR_RULE_MAX_ID = 44_999;
/** A single image-mirror batch installs at most one rule per non-builtin image host. */
const INKADE_SESSION_DNR_RULES_PER_BATCH = 50;

const SESSION_DNR_RULE_WINDOW =
  INKADE_SESSION_DNR_RULE_MAX_ID - INKADE_SESSION_DNR_RULE_MIN_ID + 1;
const SESSION_DNR_BATCH_SLOTS = Math.floor(
  SESSION_DNR_RULE_WINDOW / INKADE_SESSION_DNR_RULES_PER_BATCH,
);

/** Allocated-but-not-yet-installed ids of this realm, so two local batches never overlap. */
const inFlightSessionRuleIds = new Set<number>();

function randomSlotIndex(): number {
  const cryptoObj = (globalThis as { readonly crypto?: Crypto }).crypto;
  if (!cryptoObj?.getRandomValues) {
    throw new Error("Web Crypto CSPRNG is required to allocate DNR session rule slots");
  }
  // Rejection sampling avoids modulo bias across the bounded session rule window.
  const limit = Math.floor(0x1_0000_0000 / SESSION_DNR_BATCH_SLOTS) * SESSION_DNR_BATCH_SLOTS;
  const buf = new Uint32Array(1);
  while (true) {
    cryptoObj.getRandomValues(buf);
    const value = buf[0] ?? 0;
    if (value < limit) {
      return value % SESSION_DNR_BATCH_SLOTS;
    }
  }
}

/**
 * Allocates `count` consecutive session rule ids that collide with no other realm's installed
 * rule (`occupied`) and no concurrent batch of this realm.
 *
 * The counter used to restart at 0 in every JS realm, so a popup batch and a service-worker
 * batch both built `42501`: the second install replaced the first rule and whichever batch
 * finished first deleted the rule the other still needed. Slots now start at a
 * crypto-random offset and skip occupied ids, which makes a cross-realm collision a
 * once-in-window event instead of the norm.
 */
export function allocateSessionDnrRuleIds(options: {
  readonly count: number;
  readonly occupied?: ReadonlySet<number> | undefined;
  readonly randomSlot?: (() => number) | undefined;
}): number[] {
  const { count } = options;
  if (count <= 0) return [];
  if (count > INKADE_SESSION_DNR_RULES_PER_BATCH) {
    return [];
  }
  const occupied = options.occupied ?? new Set<number>();
  const pickSlot = options.randomSlot ?? randomSlotIndex;
  const start = Math.max(0, Math.floor(pickSlot()) % SESSION_DNR_BATCH_SLOTS);
  for (let step = 0; step < SESSION_DNR_BATCH_SLOTS; step++) {
    const baseId =
      INKADE_SESSION_DNR_RULE_MIN_ID +
      ((start + step) % SESSION_DNR_BATCH_SLOTS) * INKADE_SESSION_DNR_RULES_PER_BATCH;
    const ids = Array.from({ length: count }, (_, idx) => baseId + idx);
    if (ids.some((id) => occupied.has(id) || inFlightSessionRuleIds.has(id))) continue;
    for (const id of ids) inFlightSessionRuleIds.add(id);
    return ids;
  }
  return [];
}

/** Releases ids reserved by `allocateSessionDnrRuleIds` once the batch has been removed. */
export function releaseSessionDnrRuleIds(ids: readonly number[]): void {
  for (const id of ids) inFlightSessionRuleIds.delete(id);
}

function isCoveredByBuiltinAntiHotlinkRule(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ANTI_HOTLINK_CDN_SPECS.some((spec) =>
    spec.requestDomains.some((domain) => lower === domain || lower.endsWith(`.${domain}`)),
  );
}

export interface SessionImageRefererRuleOptions {
  /** Tabs the mirrored batch belongs to; omitting it keeps the rule realm-wide (SW mirroring). */
  readonly tabIds?: readonly number[] | undefined;
}

/**
 * Builds temporary MV3 session DNR rules that inject the clipped page's `Referer` header
 * for non-builtin domains (including same-origin anti-hotlink images) during image mirroring.
 *
 * One rule per exact image host: `requestDomains` + `urlFilter: "||host^"` narrow the rewrite to
 * the mirrored host instead of every request to that domain from every tab, and `tabIds` narrows
 * it further whenever the caller knows which tab is being mirrored.
 */
export function buildSessionImageRefererRules(
  sourcePageUrl: string,
  imageUrls: readonly string[],
  baseRuleId: number,
  options?: SessionImageRefererRuleOptions,
): WebExtDnrRule[] {
  if (!isSafeProxyFetchTarget(sourcePageUrl)) return [];
  let referer: string;
  try {
    const parsedSource = new URL(sourcePageUrl);
    if (parsedSource.protocol !== "http:" && parsedSource.protocol !== "https:") return [];
    referer = parsedSource.toString();
  } catch {
    // intentional-fallback: best-effort collection failed; empty result is a safe fallback
    return [];
  }

  const domains = new Set<string>();
  for (const raw of imageUrls) {
    if (!isSafeProxyFetchTarget(raw)) continue;
    if (!URL.canParse(raw)) continue;
    const parsedImg = new URL(raw);
    if (parsedImg.protocol !== "http:" && parsedImg.protocol !== "https:") continue;
    if (isCoveredByBuiltinAntiHotlinkRule(parsedImg.hostname)) continue;
    domains.add(parsedImg.hostname.toLowerCase());
  }

  if (domains.size === 0) return [];
  const tabIds = options?.tabIds?.filter((id) => Number.isInteger(id) && id > 0) ?? [];
  return [...domains].slice(0, INKADE_SESSION_DNR_RULES_PER_BATCH).map((domain, index) => ({
    id: baseRuleId + index,
    priority: 2,
    action: {
      type: "modifyHeaders",
      requestHeaders: [
        {
          header: "Referer",
          operation: "set",
          value: referer,
        },
      ],
    },
    condition: {
      requestDomains: [domain],
      urlFilter: `||${domain}^`,
      resourceTypes: ["xmlhttprequest", "image"],
      ...(tabIds.length > 0 ? { tabIds } : {}),
    },
  }));
}

async function readOccupiedSessionRuleIds(): Promise<ReadonlySet<number>> {
  const dnr = getWebExt()?.declarativeNetRequest;
  const occupied = new Set<number>();
  try {
    const rules = (await dnr?.getSessionRules?.()) ?? [];
    for (const rule of rules) occupied.add(rule.id);
  } catch {
    // intentional-fallback: without a readable rule list we still rely on the random slot offset
  }
  return occupied;
}

/**
 * Installs temporary MV3 session DNR Referer rules around an image-mirroring batch and cleans
 * them up unconditionally once the batch finishes.
 */
export async function withTemporaryImageRefererRules<T>(
  sourcePageUrl: string | undefined,
  imageUrls: readonly string[],
  run: () => Promise<T>,
  options?: SessionImageRefererRuleOptions,
): Promise<T> {
  if (!sourcePageUrl || !isSafeProxyFetchTarget(sourcePageUrl)) return run();
  const safeImageUrls = imageUrls.filter((url) => isSafeProxyFetchTarget(url));
  if (safeImageUrls.length === 0) return run();
  const ext = getWebExt();
  const dnr = ext?.declarativeNetRequest;
  if (!dnr?.updateSessionRules) return run();

  const occupied = await readOccupiedSessionRuleIds();
  const previewRules = buildSessionImageRefererRules(sourcePageUrl, safeImageUrls, 0, options);
  if (previewRules.length === 0) return run();
  const ruleIds = allocateSessionDnrRuleIds({
    count: previewRules.length,
    occupied,
  });
  const firstRuleId = ruleIds[0];
  if (firstRuleId === undefined) return run();
  const rules = buildSessionImageRefererRules(sourcePageUrl, safeImageUrls, firstRuleId, options);
  const allocatedIds = rules.map((rule) => rule.id);

  let installed = false;
  try {
    await dnr.updateSessionRules({ removeRuleIds: allocatedIds, addRules: rules });
    installed = true;
  } catch {
    // intentional-fallback: proceed without session rules if host lacks DNR session capability
  }
  try {
    return await run();
  } finally {
    if (installed) {
      await dnr.updateSessionRules({ removeRuleIds: allocatedIds }).catch(() => {
        // Best-effort cleanup
      });
    }
    releaseSessionDnrRuleIds(ruleIds);
  }
}

export function buildAntiHotlinkDnrRules(): WebExtDnrRule[] {
  return ANTI_HOTLINK_CDN_SPECS.map((target) => ({
    id: INKADE_DNR_RULE_BASE_ID + target.idOffset,
    priority: 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: [
        {
          header: "Referer",
          operation: "set",
          value: target.referer,
        },
      ],
    },
    condition: {
      requestDomains: target.requestDomains,
      resourceTypes: ["xmlhttprequest", "other", "image"],
    },
  }));
}

/**
 * Idempotently installs declarativeNetRequest Referer rules for strict Chinese image CDNs.
 */
export async function installImageRefererRules(): Promise<boolean> {
  const ext = getWebExt();
  if (!ext?.declarativeNetRequest?.updateDynamicRules) return false;
  const rules = buildAntiHotlinkDnrRules();
  try {
    await ext.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: rules.map((r) => r.id),
      addRules: rules,
    });
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}
