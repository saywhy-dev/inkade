import type React from "react";
import { CheckIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";

export type TaskCheckboxVariant = "complete" | "subtask" | "batch";

export interface TaskCheckboxProps
  extends Omit<React.ComponentProps<"button">, "children" | "onClick" | "aria-label"> {
  readonly checked: boolean;
  readonly variant?: TaskCheckboxVariant | undefined;
  readonly decorative?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly touchExpand?: boolean | undefined;
  readonly onCheckedChange?:
    | ((nextChecked: boolean, event: React.MouseEvent<HTMLButtonElement>) => void)
    | undefined;
}

function resolveBoxClasses(variant: TaskCheckboxVariant, checked: boolean): string {
  if (variant === "complete") {
    return cn(
      "size-[18px] rounded-full border transition-[border-color,background-color,transform] duration-[var(--duration-micro)] active:scale-95",
      checked
        ? "border-primary bg-primary text-primary-foreground"
        : "border-muted-foreground/55 bg-background text-transparent hover:border-primary/80 hover:text-primary/50",
    );
  }
  if (variant === "batch") {
    return cn(
      "size-3.5 rounded-[4px] border transition-[border-color,background-color] duration-[var(--duration-micro)]",
      checked
        ? "border-primary bg-primary text-primary-foreground"
        : "border-dashed border-muted-foreground/60 bg-background/80 hover:border-foreground/60",
    );
  }
  return cn(
    "size-3.5 rounded-sm border transition-[border-color,background-color] duration-[var(--duration-micro)]",
    checked
      ? "border-primary bg-primary text-primary-foreground"
      : "border-input bg-background",
  );
}

function resolveCheckIconClass(variant: TaskCheckboxVariant, checked: boolean): string | null {
  if (variant === "complete") {
    return cn(
      "size-2.5 stroke-[2.75]",
      !checked && "opacity-0 group-hover/ring:opacity-45",
    );
  }
  return checked ? "size-2.5 stroke-[3]" : null;
}

/**
 * Unified task completion / batch selection / subtask checkbox primitive.
 * Supports interactive `role="checkbox"` mode and `decorative` mode for nested row triggers.
 */
export function TaskCheckbox({
  checked,
  variant = "complete",
  decorative = false,
  ariaLabel,
  touchExpand = variant === "complete",
  disabled = false,
  onCheckedChange,
  className,
  type,
  ...props
}: TaskCheckboxProps): React.ReactElement {
  const boxClass = resolveBoxClasses(variant, checked);
  const iconClass = resolveCheckIconClass(variant, checked);
  const iconNode = iconClass ? <CheckIcon className={iconClass} /> : null;

  if (decorative) {
    return (
      <span
        aria-hidden="true"
        className={cn("inline-flex shrink-0 items-center justify-center", boxClass, className)}
        data-slot="task-checkbox"
        data-state={checked ? "checked" : "unchecked"}
        data-variant={variant}
      >
        {iconNode}
      </span>
    );
  }

  if (variant === "batch") {
    return (
      <button
        aria-checked={checked}
        aria-label={ariaLabel}
        className={cn(
          "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45",
          className,
        )}
        data-slot="task-checkbox"
        data-state={checked ? "checked" : "unchecked"}
        data-variant={variant}
        disabled={disabled}
        onClick={(e) => onCheckedChange?.(!checked, e)}
        role="checkbox"
        type={type ?? "button"}
        {...props}
      >
        <span aria-hidden="true" className={cn("inline-flex items-center justify-center", boxClass)}>
          {iconNode}
        </span>
      </button>
    );
  }

  return (
    <button
      aria-checked={checked}
      aria-disabled={disabled ? "true" : undefined}
      aria-label={ariaLabel}
      className={cn(
        "group/ring inline-flex shrink-0 cursor-pointer items-center justify-center focus-visible:outline-2 focus-visible:outline-ring",
        touchExpand && "[--inkade-touch-expand-block-pad:13px] [--inkade-touch-expand-inline-pad:13px]",
        boxClass,
        disabled && "cursor-not-allowed opacity-45",
        className,
      )}
      data-slot="task-checkbox"
      data-state={checked ? "checked" : "unchecked"}
      data-touch-expand={touchExpand ? "true" : undefined}
      data-variant={variant}
      disabled={disabled}
      onClick={(e) => onCheckedChange?.(!checked, e)}
      role="checkbox"
      type={type ?? "button"}
      {...props}
    >
      {iconNode}
    </button>
  );
}
