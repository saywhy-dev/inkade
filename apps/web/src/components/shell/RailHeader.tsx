import { Button, cn } from "@inkade/ui";
import { CloseIcon, PanelRightCloseIcon } from "@inkade/ui/icons";
import type React from "react";

export interface RailHeaderProps {
  readonly title: string;
  readonly isDrawer?: boolean | undefined;
  readonly closeAriaLabel: string;
  readonly onClose?: (() => void) | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly bordered?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Shared 44px right-rail header used across all right-rail modes (Inspector, Focus, TOC).
 */
export function RailHeader({
  title,
  isDrawer = false,
  closeAriaLabel,
  onClose,
  trailing,
  bordered = true,
  className,
}: RailHeaderProps): React.ReactElement {
  return (
    <div
      className={cn(
        "flex h-[var(--inkade-header-h)] shrink-0 items-center justify-between gap-2 px-3.5",
        bordered && "border-b border-[var(--inkade-divider)]",
        className,
      )}
      data-pane-tier="shell"
      data-slot="rail-header"
    >
      <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </p>
      <div className="flex shrink-0 items-center gap-1 [--inkade-touch-expand-block-pad:10px] [--inkade-touch-expand-inline-pad:2px]">
        {trailing}
        {onClose ? (
          <Button
            aria-label={closeAriaLabel}
            data-touch-expand="true"
            onClick={onClose}
            size="icon-xs"
            variant="ghost"
          >
            {isDrawer ? <CloseIcon /> : <PanelRightCloseIcon />}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
