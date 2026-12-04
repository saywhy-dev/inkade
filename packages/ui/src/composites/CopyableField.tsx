"use client";

import type React from "react";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { cn } from "../lib/utils.ts";
import { CopyButton } from "../primitives/copy-button.tsx";

export interface CopyableFieldProps {
  readonly label?: React.ReactNode;
  readonly value: string;
  readonly description?: React.ReactNode;
  readonly copyLabel?: string | undefined;
  readonly copiedLabel?: string | undefined;
  readonly onCopy?: ((value: string) => void) | undefined;
  readonly className?: string | undefined;
  readonly inputClassName?: string | undefined;
  readonly testId?: string | undefined;
}

/** Read-only mono value + copy button, used by token / pairing / share panels. */
export function CopyableField({
  label,
  value,
  description,
  copyLabel,
  copiedLabel,
  onCopy,
  className,
  inputClassName,
  testId,
}: CopyableFieldProps): React.ReactElement {
  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)} data-testid={testId}>
      {label ? (
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      ) : null}
      <div className="flex w-full min-w-0 items-center gap-2">
        <Input
          className={cn("font-mono text-xs", inputClassName)}
          readOnly
          value={value}
        />
        <CopyButton
          copiedLabel={copiedLabel}
          label={copyLabel}
          onCopy={onCopy}
          value={value}
        />
      </div>
      {description ? (
        <p className="text-xs text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}
