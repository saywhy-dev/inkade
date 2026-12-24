"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useState } from "react";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { Input, type InputProps } from "../control-ui/adapters/inkade-input.tsx";
import { EyeIcon, EyeOffIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";

export interface SecretInputProps extends Omit<InputProps, "type" | "endAddon"> {
  readonly visible?: boolean | undefined;
  readonly defaultVisible?: boolean | undefined;
  readonly onVisibleChange?: ((visible: boolean) => void) | undefined;
  readonly visibilityLabel?: string | undefined;
  readonly toggleClassName?: string | undefined;
}

/**
 * Password input with an accessible show/hide toggle built on the shared Input endAddon slot.
 */
export function SecretInput({
  visible,
  defaultVisible = false,
  onVisibleChange,
  visibilityLabel,
  toggleClassName,
  className,
  disabled,
  ...props
}: SecretInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [internalVisible, setInternalVisible] = useState(defaultVisible);
  const isVisible = visible ?? internalVisible;
  const label = visibilityLabel ?? t("composites.toggleSecretVisibility");

  const toggleVisibility = (): void => {
    const next = !isVisible;
    if (visible === undefined) setInternalVisible(next);
    onVisibleChange?.(next);
  };

  return (
    <Input
      {...props}
      className={cn("w-full", className)}
      disabled={disabled}
      endAddon={
        <Button
          aria-label={label}
          aria-pressed={isVisible}
          className={cn(
            "size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5",
            toggleClassName,
          )}
          disabled={disabled}
          onClick={toggleVisibility}
          size="icon-xs"
          title={label}
          type="button"
          variant="ghost"
        >
          {isVisible ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
        </Button>
      }
      type={isVisible ? "text" : "password"}
    />
  );
}
