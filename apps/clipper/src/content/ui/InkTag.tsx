import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

export type InkTagVariant = "region" | "locked" | "draft" | "kbd";

const TAG_VARIANT_CLASS: Readonly<Record<InkTagVariant, string>> = {
  region: "ink-region-tag",
  locked: "ink-locked-pill",
  draft: "ink-draft-pill",
  kbd: "ink-kbd",
};

export interface InkTagProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  readonly variant?: InkTagVariant | undefined;
  readonly dot?: boolean | undefined;
  readonly style?: CSSProperties | undefined;
  readonly children: ReactNode;
}

/**
 * Lightweight Shadow DOM tag/pill/kbd primitive mapped onto `PAGE_UI_TOKENS`
 * classes (`--ink-float-*`, `--ink-accent-*`) with zero external UI runtime cost.
 */
export function InkTag({
  variant = "region",
  dot = false,
  className,
  children,
  ...rest
}: InkTagProps) {
  const mergedClassName = [TAG_VARIANT_CLASS[variant], className].filter(Boolean).join(" ");

  if (variant === "kbd") {
    return (
      <kbd className={mergedClassName} {...rest}>
        {children}
      </kbd>
    );
  }

  return (
    <span className={mergedClassName} {...rest}>
      {dot ? <span className="ink-region-tag-dot" /> : null}
      {children}
    </span>
  );
}
