import { cn } from "../lib/utils.ts";
import type React from "react";

export interface PaneHeaderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  /** Leading identity/title slot. Shares the same non-wrapping row as `children`. */
  readonly leading?: React.ReactNode | undefined;
  /** Primary slot rendered between `leading` and `actions`. */
  readonly children?: React.ReactNode | undefined;
  /** High-frequency actions kept visible in the 40px row. */
  readonly actions?: React.ReactNode | undefined;
  /** Low-frequency actions, normally a `⋯` overflow menu. */
  readonly overflow?: React.ReactNode | undefined;
  /** Sibling panes with the same group are geometrically paired by the seam gates. */
  readonly seamGroup?: string | undefined;
}

/**
 * Canonical 40px pane subheader. The component is the sole owner of the pane divider hairline:
 * callers provide slots only and cannot make the row wrap or grow via padding/className.
 */
export function PaneHeader({
  leading,
  children,
  actions,
  overflow,
  seamGroup,
  className,
  ...rest
}: PaneHeaderProps): React.ReactElement {
  return (
    <div
      {...rest}
      className={cn(
        "box-border flex h-[var(--inkade-pane-header-h)] shrink-0 flex-nowrap items-center justify-between gap-2 overflow-hidden border-b border-[var(--inkade-pane-divider)] px-[var(--inkade-pad-pane)]",
        className,
      )}
      data-pane-header="true"
      data-pane-seam-group={seamGroup}
      data-slot="pane-header"
    >
      <div className="flex h-full min-w-0 flex-1 items-stretch gap-1.5 [&>:not([data-control-family='tabs'])]:self-center">
        {leading}
        {children}
      </div>
      {actions || overflow ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {actions}
          {overflow}
        </div>
      ) : null}
    </div>
  );
}
