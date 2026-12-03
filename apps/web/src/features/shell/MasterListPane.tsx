import { cn, INKADE_MEDIA_QUERIES, ResizeHandle } from "@inkade/ui";
import type React from "react";
import { useMediaQuery } from "usehooks-ts";
import type { PersistedPaneId } from "./preferences-store.ts";
import { usePersistedPaneWidth } from "./use-persisted-pane-width.ts";

export interface MasterListPaneProps {
  readonly pane: PersistedPaneId;
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly resizeAriaLabel: string;
  readonly desktopBreakpoint?: "md" | "lg" | undefined;
  readonly hideOnMobileWhenSelected?: boolean | undefined;
  readonly mobileStacked?: boolean | undefined;
  readonly header?: React.ReactNode | undefined;
  readonly secondaryFilters?: React.ReactNode | undefined;
  readonly banners?: React.ReactNode | undefined;
  readonly footer?: React.ReactNode | undefined;
  readonly testId?: string | undefined;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}

/**
 * Permanent resizable master-list shell shared across Inbox, Library (list), and Threads.
 * Owns width persistence via preferences-store and vertical ResizeHandle geometry;
 * visual row presentation is isolated in MasterListRow below.
 */
export function MasterListPane({
  pane,
  defaultWidth,
  minWidth,
  maxWidth,
  resizeAriaLabel,
  desktopBreakpoint = "md",
  hideOnMobileWhenSelected = false,
  mobileStacked = false,
  header,
  secondaryFilters,
  banners,
  footer,
  testId,
  className,
  children,
}: MasterListPaneProps): React.ReactElement {
  const listPane = usePersistedPaneWidth({
    pane,
    defaultWidth,
    minWidth,
    maxWidth,
    side: "left",
  });
  const isDesktop = useMediaQuery(
    desktopBreakpoint === "lg" ? INKADE_MEDIA_QUERIES.lg : INKADE_MEDIA_QUERIES.min768,
  );

  const sectionClassName =
    desktopBreakpoint === "lg"
      ? cn(
          "flex min-h-0 flex-col bg-background lg:flex-none lg:shrink-0",
          mobileStacked ? "max-h-[55vh] border-b border-border/60 lg:max-h-none lg:border-b-0" : "w-full flex-1",
          className,
        )
      : cn(
          "min-h-0 w-full flex-1 flex-col bg-background md:flex-none md:shrink-0",
          hideOnMobileWhenSelected ? "hidden md:flex" : "flex",
          className,
        );

  return (
    <>
      <section
        className={sectionClassName}
        data-slot="master-list-pane"
        data-testid={testId}
        style={isDesktop ? { width: `${listPane.width}px` } : undefined}
      >
        {header}
        {secondaryFilters}
        {banners}
        {children}
        {footer}
      </section>

      <ResizeHandle
        ariaLabel={resizeAriaLabel}
        className={desktopBreakpoint === "lg" ? "hidden lg:block" : "hidden md:block"}
        onReset={listPane.resetWidth}
        onResizeDelta={listPane.resizeByDelta}
        onResizeEnd={() => listPane.setIsResizing(false)}
        onResizeStart={() => listPane.setIsResizing(true)}
        orientation="vertical"
        valueMax={maxWidth}
        valueMin={minWidth}
        valueNow={listPane.width}
      />
    </>
  );
}

export type MasterListRowElementProps =
  | ({
      readonly as?: "button" | undefined;
      readonly elementRef?: ((el: HTMLButtonElement | null) => void) | undefined;
    } & React.ButtonHTMLAttributes<HTMLButtonElement>)
  | ({
      readonly as: "div";
      readonly elementRef?: ((el: HTMLDivElement | null) => void) | undefined;
    } & React.HTMLAttributes<HTMLDivElement>);

export type MasterListRowProps = MasterListRowElementProps & {
  readonly selected?: boolean | undefined;
};

/**
 * Pure presentational row for master-detail queues.
 * Selected state only changes background fill — never margin, padding, width, or border widths —
 * preventing horizontal text jitter across selection changes.
 */
export function MasterListRow(props: MasterListRowProps): React.ReactElement {
  const { selected = false, className, children } = props;
  const rowClassName = cn(
    "group flex w-full cursor-pointer flex-col rounded-md px-2.5 text-left transition-colors duration-[var(--duration-micro)]",
    selected ? "bg-surface-active" : "bg-transparent hover:bg-accent",
    className,
  );

  if (props.as === "div") {
    const {
      as: _as,
      selected: _selected,
      className: _className,
      elementRef,
      children: _children,
      ...divProps
    } = props;
    return (
      <div
        {...divProps}
        className={rowClassName}
        data-active={selected ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        data-slot="master-list-row"
        ref={elementRef}
      >
        {children}
      </div>
    );
  }

  const {
    as: _as,
    selected: _selected,
    className: _className,
    elementRef,
    children: _children,
    type = "button",
    ...buttonProps
  } = props;
  return (
    <button
      {...buttonProps}
      className={rowClassName}
      data-active={selected ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-slot="master-list-row"
      ref={elementRef}
      type={type}
    >
      {children}
    </button>
  );
}
