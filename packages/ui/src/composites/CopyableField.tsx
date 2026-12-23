"use client";

import type React from "react";
import { useId } from "react";
import type { ButtonSize } from "../control-ui/adapters/inkade-button.tsx";
import { Input, type InputSize } from "../control-ui/adapters/inkade-input.tsx";
import { cn } from "../lib/utils.ts";
import { CopyButton } from "../primitives/copy-button.tsx";

const COPY_BUTTON_SIZE_MAP: Readonly<Record<InputSize, ButtonSize>> = {
  xs: "icon-xs",
  sm: "icon-sm",
  default: "icon",
  lg: "icon-lg",
};

export interface CopyableFieldProps {
  readonly label?: React.ReactNode;
  readonly value: string;
  readonly description?: React.ReactNode;
  readonly copyLabel?: string | undefined;
  readonly copiedLabel?: string | undefined;
  readonly onCopy?: ((value: string) => void) | undefined;
  readonly size?: InputSize | undefined;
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
  size = "default",
  className,
  inputClassName,
  testId,
}: CopyableFieldProps): React.ReactElement {
  const generatedId = useId();
  const inputId = testId ? `${testId}-input` : generatedId;

  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)} data-testid={testId}>
      {label ? (
        <label className="text-xs font-medium text-muted-foreground" htmlFor={inputId}>
          {label}
        </label>
      ) : null}
      <div className="flex w-full min-w-0 items-center gap-2">
        <Input
          className={cn("font-mono text-xs", inputClassName)}
          id={inputId}
          readOnly
          size={size}
          value={value}
        />
        <CopyButton
          copiedLabel={copiedLabel}
          label={copyLabel}
          onCopy={onCopy}
          size={COPY_BUTTON_SIZE_MAP[size]}
          value={value}
        />
      </div>
      {description ? (
        <p className="text-xs text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}
