import type { ClipperUiStatus } from "./clipper-ui-helpers.ts";

/** Extracts a human-readable message from an unknown thrown value. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Success banner status for a clipper surface. */
export function statusSuccess(text: string, docId?: string): ClipperUiStatus {
  return { kind: "success", text, docId };
}

/** Error banner status for a clipper surface. */
export function statusError(text: string): ClipperUiStatus {
  return { kind: "error", text };
}
