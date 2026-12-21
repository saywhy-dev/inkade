import { z } from "zod";

import {
  extractSourceDomain,
  isSafeExportHref,
  isSafeExportSrc,
  isSafeExternalDeepLink,
  isSafeExternalUrl,
  normalizeBaseUrl,
} from "./utils/url.ts";

export { compileSafeRegex, isSafeRegexPattern } from "./url-regex-pure.ts";
export { safeDecodeUriComponent } from "./url-pure.ts";
export { rehypeSafeUrlAttributes, sanitizeHastUrlAttributes } from "./url-rehype-pure.ts";
export {
  extractSourceDomain,
  isSafeExportHref,
  isSafeExportSrc,
  isSafeExternalDeepLink,
  isSafeExternalUrl,
  normalizeBaseUrl,
};

/**
 * Shared URL / regex safety primitives. Every URL that crosses a trust boundary
 * (embed bridge, mobile bridge, DOCX import, Garden & standalone HTML export)
 * must be validated here so the allowlist stays single-sourced.
 */

export const safeExternalUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(isSafeExternalUrl, "Unsafe external URL");
