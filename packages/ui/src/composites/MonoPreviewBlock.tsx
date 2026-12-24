"use client";

import type React from "react";
import { cn } from "../lib/utils.ts";
import { CopyButton } from "../primitives/copy-button.tsx";

export interface MonoPreviewBlockProps {
  readonly title?: React.ReactNode;
  readonly content: string;
  readonly maxHeightClassName?: string | undefined;
  readonly copyable?: boolean | undefined;
  readonly copyLabel?: string | undefined;
  readonly copiedLabel?: string | undefined;
  readonly wrap?: boolean | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  readonly onCopy?: ((value: string) => void) | undefined;
}

/** Shared monospace preview surface for JSON / command / template snippets. */
export function MonoPreviewBlock({
  title,
  content,
  maxHeightClassName = "max-h-64",
  copyable = true,
  copyLabel,
  copiedLabel,
  wrap = false,
  className,
  testId,
  onCopy,
}: MonoPreviewBlockProps): React.ReactElement {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--radius-panel)] border border-border/70 bg-muted/40",
        className,
      )}
      data-testid={testId}
    >
      {title || copyable ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
          <span className="truncate text-xs font-medium text-muted-foreground">
            {title}
          </span>
          {copyable ? (
            <CopyButton
              copiedLabel={copiedLabel}
              label={copyLabel}
              onCopy={onCopy}
              value={content}
            />
          ) : null}
        </div>
      ) : null}
      <pre
        className={cn(
          "overflow-auto px-3 py-2.5 font-mono text-[11px] leading-relaxed text-foreground",
          wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
          maxHeightClassName,
        )}
      >
        {content}
      </pre>
    </div>
  );
}
