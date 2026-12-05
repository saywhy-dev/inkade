import { cn } from "@inkade/ui";
import type React from "react";
import { createContext, useContext } from "react";

export type ViewHeaderBarVariant = "embedded" | "inline";

const ViewHeaderVariantContext = createContext<ViewHeaderBarVariant>("inline");

export function ViewHeaderVariantProvider({
  value,
  children,
}: {
  readonly value: ViewHeaderBarVariant;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <ViewHeaderVariantContext.Provider value={value}>
      {children}
    </ViewHeaderVariantContext.Provider>
  );
}

export interface ViewHeaderBarProps {
  readonly title?: React.ReactNode | undefined;
  readonly actions?: React.ReactNode | undefined;
  readonly testId?: string | undefined;
  readonly variant?: ViewHeaderBarVariant | undefined;
  readonly className?: string | undefined;
  readonly children?: React.ReactNode | undefined;
}

/**
 * Pure presentational 3-slot view header shell (`title` / `actions` / `testId`).
 * Renders inside TopHeaderBar (`variant="embedded"`) on desktop or as a compact 40px header row
 * (`variant="inline"`) on mobile, embedded views without topbar, and Library nested previews.
 */
export function ViewHeaderBar({
  title,
  actions,
  testId,
  variant,
  className,
  children,
}: ViewHeaderBarProps): React.ReactElement {
  const inheritedVariant = useContext(ViewHeaderVariantContext);
  const resolvedVariant = variant ?? inheritedVariant;
  const hasControls = Boolean(children || actions);

  if (resolvedVariant === "embedded") {
    return (
      <div
        className={cn("@container/header flex min-w-0 flex-1 items-center justify-between gap-2", className)}
        data-slot="view-header-bar"
        data-testid={testId}
      >
        {title ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">{title}</div>
        ) : (
          <span className="sr-only" />
        )}
        {hasControls ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {children}
            {actions}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <header
      className={cn(
        "@container/header flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5 sm:h-10 sm:flex-nowrap sm:px-4 sm:py-0",
        className,
      )}
      data-slot="view-header-bar-inline"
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
