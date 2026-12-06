import type { InkadeErrorCode } from "@inkade/core";

export class InkadeApiError extends Error {
  readonly status: number;
  readonly code: InkadeErrorCode | (string & {});
  readonly details?: Record<string, unknown> | undefined;

  constructor(
    status: number,
    code: InkadeErrorCode | (string & {}),
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "InkadeApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isInkadeApiError(error: unknown): error is InkadeApiError {
  return error instanceof InkadeApiError;
}

/**
 * Classifies connectivity/transport failures (browser offline, TypeError, gateway errors >= 502,
 * or connection-level error messages) for consistent offline retry decisions across Web/Mobile/Clipper.
 */
export function isLikelyNetworkError(error: unknown): boolean {
  const nav = (globalThis as { readonly navigator?: { readonly onLine?: boolean } }).navigator;
  if (nav?.onLine === false) return true;
  if (isInkadeApiError(error)) {
    return error.status === 0 || error.status >= 502;
  }
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /failed to fetch|networkerror|network request failed|fetch failed|econnrefused|enotfound|etimedout|timeout|offline/i.test(
    message,
  );
}
