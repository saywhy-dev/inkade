import { t as defaultClipperT } from "@inkade/i18n/clipper";
import { classifyClipperErrorCode, type ClipperErrorCode } from "./webext.ts";

const CLIPPER_ERROR_KEY_MAP = {
  UNKNOWN: "clipper.errorUnknown",
  UNKNOWN_WRITE_OUTCOME: "clipper.errorUnknownWriteOutcome",
  TIMEOUT: "clipper.errorTimeout",
  NETWORK_ERROR: "clipper.errorNetwork",
  UNAUTHORIZED: "clipper.errorUnauthorized",
  FORBIDDEN: "clipper.errorForbidden",
  NOT_FOUND: "clipper.errorNotFound",
  CONFLICT: "clipper.errorConflict",
  VALIDATION_ERROR: "clipper.errorValidation",
  RATE_LIMITED: "clipper.errorRateLimited",
  INTERNAL_ERROR: "clipper.errorInternal",
  PROTOCOL_VERSION_MISMATCH: "clipper.errorProtocolMismatch",
  STORAGE_QUOTA_EXCEEDED: "clipper.errorInternal",
} as const satisfies Readonly<Record<ClipperErrorCode, string>>;

export type ClipperErrorTranslationKey =
  (typeof CLIPPER_ERROR_KEY_MAP)[ClipperErrorCode];

export interface FormatLocalizedClipperErrorOptions {
  /** Safe localized fallback used only when the error is unclassified. */
  readonly fallback?: string | undefined;
  /** True for mutating requests where timeout/network/5xx may have committed server-side. */
  readonly isWriteOperation?: boolean | undefined;
  /** Optional translator (e.g. from `@inkade/i18n` in popup/options/sidepanel views). */
  readonly t?: ((key: ClipperErrorTranslationKey) => string) | undefined;
}

const UNKNOWN_WRITE_OUTCOME_CODES: ReadonlySet<ClipperErrorCode> = new Set([
  "UNKNOWN_WRITE_OUTCOME",
  "TIMEOUT",
  "NETWORK_ERROR",
  "INTERNAL_ERROR",
]);

/**
 * Formats an unknown error into localized Clipper UI copy via `@inkade/i18n/clipper`
 * (or the caller-supplied `options.t`). Lives outside `webext.ts` so the classic
 * `content-loader.js` script stays under its 15 KB budget.
 */
export function formatLocalizedClipperError(
  err: unknown,
  options?: FormatLocalizedClipperErrorOptions,
): string {
  const translate = options?.t ?? defaultClipperT;
  const code = classifyClipperErrorCode(err);
  if (options?.isWriteOperation === true && UNKNOWN_WRITE_OUTCOME_CODES.has(code)) {
    return String(translate("clipper.errorUnknownWriteOutcome"));
  }
  if (code !== "UNKNOWN") {
    return String(translate(CLIPPER_ERROR_KEY_MAP[code]));
  }
  return options?.fallback ?? String(translate("clipper.errorUnknown"));
}
