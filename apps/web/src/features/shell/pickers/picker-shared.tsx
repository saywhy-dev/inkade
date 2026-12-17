import { Button, cn } from "@inkade/ui";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";

export const PICKER_NONE_VALUE = "__inkade_picker_none__";

export interface DomainPickerBaseProps {
  readonly trigger?: React.ReactElement | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly variant?: "outline" | "secondary" | "ghost" | undefined;
  readonly className?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly searchMode?: "auto" | "always" | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export function PickerSelectTrigger({
  leading,
  label,
  isPlaceholder = false,
  ariaLabel,
  testId,
  size = "xs",
  variant = "outline",
  className,
  disabled = false,
  ...rest
}: {
  readonly leading?: React.ReactNode | undefined;
  readonly label: string;
  readonly isPlaceholder?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly variant?: "outline" | "secondary" | "ghost" | undefined;
  readonly className?: string | undefined;
  readonly disabled?: boolean | undefined;
}): React.ReactElement {
  const resolvedAriaLabel =
    ariaLabel && label && !ariaLabel.includes(label)
      ? `${label} — ${ariaLabel}`
      : (ariaLabel ?? label);
  return (
    <Button
      aria-label={resolvedAriaLabel}
      className={cn(
        "justify-between gap-1.5 font-normal",
        size === "xs" && "h-7 px-2 text-xs sm:h-7",
        className,
      )}
      data-testid={testId}
      disabled={disabled}
      size={size}
      type="button"
      variant={variant}
      {...rest}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        {leading}
        <span
          className={cn("min-w-0 flex-1 truncate text-left", isPlaceholder && "text-muted-foreground")}
          data-slot="value-text"
        >
          {label}
        </span>
      </span>
      <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground opacity-70" />
    </Button>
  );
}
