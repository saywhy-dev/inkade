export type UnknownErrorTranslator = (key: "common.unknownError") => string;

/**
 * Formats an unknown thrown error into a user-displayable message using `@inkade/i18n` fallback.
 */
export function formatErrorMessage(error: unknown, t: UnknownErrorTranslator): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  return t("common.unknownError");
}
