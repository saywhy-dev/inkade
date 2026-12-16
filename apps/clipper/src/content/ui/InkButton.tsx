import type { ButtonHTMLAttributes, ReactNode } from "react";

export type InkButtonVariant = "default" | "primary" | "danger" | "icon";

const BUTTON_VARIANT_CLASS: Readonly<Record<InkButtonVariant, string>> = {
  default: "ink-btn-sm",
  primary: "ink-btn-sm primary",
  danger: "ink-btn-sm danger",
  icon: "ink-icon-btn",
};

export interface InkButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  readonly variant?: InkButtonVariant | undefined;
  readonly active?: boolean | undefined;
  readonly children: ReactNode;
}

/**
 * Lightweight Shadow DOM button primitive mapped onto `PAGE_UI_TOKENS` CSS classes
 * without importing the heavier `@inkade/ui` workspace package.
 */
export function InkButton({
  variant = "default",
  active = false,
  className,
  type = "button",
  children,
  ...rest
}: InkButtonProps) {
  const baseClass = BUTTON_VARIANT_CLASS[variant];
  const activeClass =
    active && (variant === "icon" ? "active" : "primary");
  const mergedClassName = [baseClass, activeClass, className].filter(Boolean).join(" ");

  return (
    <button className={mergedClassName} type={type} {...rest}>
      {children}
    </button>
  );
}
