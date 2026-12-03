import { cn } from "@inkade/ui";
import type React from "react";
import { createPortal } from "react-dom";
import { useInkadeViewsContext, type WorkspaceRightRailKind } from "../context.tsx";

export interface PageHeaderSlotProps {
  readonly title?: React.ReactNode | undefined;
  readonly actions?: React.ReactNode | undefined;
  readonly children?: React.ReactNode | undefined;
  readonly className?: string | undefined;
  readonly fallbackClassName?: string | undefined;
  readonly testId?: string | undefined;
}

/**
 * Portals view-level header controls into the host shell's single 44px chrome row
 * when `environment.headerSlotElement` is provided; otherwise falls back to a single
 * compact 40px standalone header strip for Mode B/C embeds and isolated mounts.
 */
export function PageHeaderSlot({
  title,
  actions,
  children,
  className,
  fallbackClassName,
  testId,
}: PageHeaderSlotProps): React.ReactElement {
  const { environment } = useInkadeViewsContext();
  const hasControls = Boolean(children || actions);

  if (environment.headerSlotElement) {
    return createPortal(
      <div
        className={cn("flex min-w-0 flex-1 items-center justify-between gap-2", className)}
        data-slot="page-header-slot-content"
        data-testid={testId}
      >
        {title ? (
          <div className="flex min-w-0 items-center gap-2 truncate">{title}</div>
        ) : (
          <span className="sr-only" />
        )}
        {hasControls ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {children}
            {actions}
          </div>
        ) : null}
      </div>,
      environment.headerSlotElement,
    );
  }

  return (
    <header
      className={cn(
        "flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5 sm:h-10 sm:flex-nowrap sm:px-4 sm:py-0",
        fallbackClassName,
      )}
      data-slot="page-header-slot-fallback"
      data-testid={testId}
    >
      <div className="flex min-w-0 max-w-full flex-1 items-center gap-2 overflow-hidden">
        {title}
      </div>
      {hasControls ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {children}
          {actions}
        </div>
      ) : null}
    </header>
  );
}

export interface WorkspaceRightRailSlotProps {
  readonly kind: WorkspaceRightRailKind;
  readonly open: boolean;
  readonly children: React.ReactNode;
}

/**
 * Coordinates mutually-exclusive right-rail panels ("focus", "inspector", "toc",
 * "comments", "ask") inside the host shell's shared rail slot, with standalone fallback.
 */
export function WorkspaceRightRailSlot({
  kind,
  open,
  children,
}: WorkspaceRightRailSlotProps): React.ReactNode {
  const { environment, hostActions } = useInkadeViewsContext();
  const isHostManaged = typeof hostActions.setActiveRightRail === "function";

  if (isHostManaged) {
    if (!open || environment.activeRightRail !== kind) {
      return null;
    }
    if (environment.rightRailSlotElement) {
      return createPortal(children, environment.rightRailSlotElement);
    }
    return null;
  }

  if (!open) {
    return null;
  }
  return <>{children}</>;
}
