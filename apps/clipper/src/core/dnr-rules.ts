import {
  ANTI_HOTLINK_CDN_SPECS,
  INKADE_DNR_RULE_BASE_ID,
} from "../shared/extension-manifest-meta.ts";
import { getWebExt, type WebExtDnrRule } from "../shared/webext.ts";

export { INKADE_DNR_RULE_BASE_ID };

const INKADE_SESSION_DNR_RULE_BASE_ID = 42_500;
let sessionDnrBatchCounter = 0;

function isCoveredByBuiltinAntiHotlinkRule(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ANTI_HOTLINK_CDN_SPECS.some((spec) =>
    spec.requestDomains.some((domain) => lower === domain || lower.endsWith(`.${domain}`)),
  );
}

/**
 * Builds temporary MV3 session DNR rules that inject the clipped page's `Referer` header
 * for non-builtin domains (including same-origin anti-hotlink images) during image mirroring.
 */
export function buildSessionImageRefererRules(
  sourcePageUrl: string,
  imageUrls: readonly string[],
  baseRuleId: number,
): WebExtDnrRule[] {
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
    try {
      const parsedImg = new URL(raw);
      if (parsedImg.protocol !== "http:" && parsedImg.protocol !== "https:") continue;
      if (isCoveredByBuiltinAntiHotlinkRule(parsedImg.hostname)) continue;
      domains.add(parsedImg.hostname.toLowerCase());
    } catch {
      // Skip invalid URLs
    }
  }

  if (domains.size === 0) return [];
  return [
    {
      id: baseRuleId,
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
        requestDomains: [...domains],
        resourceTypes: ["xmlhttprequest", "other", "image"],
      },
    },
  ];
}

/**
 * Installs temporary MV3 session DNR Referer rules around an image-mirroring batch and cleans
 * them up unconditionally once the batch finishes.
 */
export async function withTemporaryImageRefererRules<T>(
  sourcePageUrl: string | undefined,
  imageUrls: readonly string[],
  run: () => Promise<T>,
): Promise<T> {
  if (!sourcePageUrl) return run();
  const ext = getWebExt();
  const dnr = ext?.declarativeNetRequest;
  if (!dnr?.updateSessionRules) return run();

  sessionDnrBatchCounter = (sessionDnrBatchCounter + 1) % 1000;
  const ruleId = INKADE_SESSION_DNR_RULE_BASE_ID + sessionDnrBatchCounter;
  const rules = buildSessionImageRefererRules(sourcePageUrl, imageUrls, ruleId);
  if (rules.length === 0) return run();

  const ruleIds = rules.map((r) => r.id);
  let installed = false;
  try {
    await dnr.updateSessionRules({ removeRuleIds: ruleIds, addRules: rules });
    installed = true;
  } catch {
    // Best-effort: proceed without session rules if host lacks DNR session capability
  }
  try {
    return await run();
  } finally {
    if (installed) {
      await dnr.updateSessionRules({ removeRuleIds: ruleIds }).catch(() => {
        // Best-effort cleanup
      });
    }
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
