import {
  ANTI_HOTLINK_CDN_SPECS,
  INKADE_DNR_RULE_BASE_ID,
} from "../shared/extension-manifest-meta.ts";
import { getWebExt, type WebExtDnrRule } from "../shared/webext.ts";

export { INKADE_DNR_RULE_BASE_ID };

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
    return false;
  }
}
