import { isSafeExternalUrl } from "@inkade/core";

/**
 * Non-`http(s)` schemes the mobile shell intentionally hands to the OS.
 * `mailto:`/`tel:` cannot execute script or open in-app handlers, unlike `intent://`,
 * `content://`, `market://`, `inkade://` or `file://`.
 */
const SAFE_OS_LAUNCH_SCHEMES = ["mailto:", "tel:"] as const;

const WHITESPACE_OR_CONTROL = /[\u0000-\u0020\u007f]/;

/**
 * Resolves the URL a WebView `open_external` navigation is allowed to hand to `Linking.openURL`.
 *
 * The embedded canvas classifies every non-`http(s)` scheme as `open_external`, so without this
 * gate any scheme written in document Markdown (`intent://`, `content://`, `inkade://`, `file://`,
 * app deep links, …) would trigger an OS-level app launch from a note the user trusts. Only
 * `http(s)` URLs that pass `@inkade/core` `isSafeExternalUrl` and explicitly allowlisted
 * `mailto:`/`tel:` targets survive; everything else stays blocked.
 */
export function resolveMobileExternalLaunchUrl(rawUrl: string): string | null {
  const clean = rawUrl.trim();
  if (!clean) return null;
  if (isSafeExternalUrl(clean)) return clean;

  const lowered = clean.toLowerCase();
  for (const scheme of SAFE_OS_LAUNCH_SCHEMES) {
    if (!lowered.startsWith(scheme)) continue;
    const body = clean.slice(scheme.length);
    if (body.trim().length === 0) return null;
    if (WHITESPACE_OR_CONTROL.test(body)) return null;
    return clean;
  }
  return null;
}
