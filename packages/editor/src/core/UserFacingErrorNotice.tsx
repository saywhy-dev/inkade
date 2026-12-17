"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn, resolveUserFacingError } from "@inkade/ui";
import type React from "react";

export interface EditorResolvedError {
  readonly message: string;
  readonly detail: string | null;
}

/**
 * Maps any thrown error through `@inkade/ui` `resolveUserFacingError` and preserves redacted
 * diagnostic details for collapsible technical disclosure.
 */
export function resolveEditorError(
  error: unknown,
  fallbackDescription: string,
): EditorResolvedError {
  const resolved = resolveUserFacingError(error, { fallbackDescription });
  const message = resolved.description;
  const redactedDetail = resolved.technicalDetail?.trim() ?? null;
  return {
    message,
    detail: redactedDetail && redactedDetail !== message ? redactedDetail : null,
  };
}

/**
 * Collapsible technical diagnostics disclosure tucked below humanized user-facing error copy.
 */
export function TechnicalErrorDetails({
  detail,
  className,
}: {
  readonly detail?: string | null | undefined;
  readonly className?: string | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const trimmed = detail?.trim();
  if (!trimmed) return null;

  return (
    <details
      className={cn("mt-1.5 text-[11px] opacity-85", className)}
      data-slot="error-technical-details"
    >
      <summary className="cursor-pointer select-none font-medium">
        {t("editor.technicalDetails")}
      </summary>
      <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded border border-border/50 bg-background/60 px-2 py-1 font-mono text-[10.5px] leading-snug">
        {trimmed}
      </pre>
    </details>
  );
}
