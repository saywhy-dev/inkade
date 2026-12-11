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
 * Owns width persistence, vertical ResizeHandle geometry, and slot chrome (40px header,
 * edge-to-edge dividers, 10px pane inset). Never adds `border-l` (AppShell/ResizeHandle owns it).
 */
export function MasterListPane({
  pane,
  defaultWidth,
  minWidth,
  maxWidth,
  resizeAriaLabel,
  desktopBreakpoint = "md",
  hideOnMobileWhenSelected = false,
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
    desktopBreakpoint === "lg" ? INKADE_MEDIA_QUERIES.lg : INKADE_MEDIA_QUERIES.md,
  );

  const sectionClassName =
    desktopBreakpoint === "lg"
      ? cn(
          "min-h-0 w-full flex-1 flex-col bg-background lg:flex-none lg:shrink-0",
          hideOnMobileWhenSelected ? "hidden lg:flex" : "flex",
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
        {header ? (
          <div
            className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center gap-1.5 border-b border-[var(--inkade-divider)] px-[var(--inkade-pad-pane)]"
            data-slot="master-list-header"
          >
            {header}
          </div>
        ) : null}
        {secondaryFilters ? (
          <div
            className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--inkade-divider)] px-[var(--inkade-pad-pane)] py-1.5"
            data-slot="master-list-filters"
          >
            {secondaryFilters}
          </div>
        ) : null}
        {banners ? (
          <div
            className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--inkade-divider)] p-[var(--inkade-pad-pane)] empty:hidden"
            data-slot="master-list-banners"
          >
            {banners}
          </div>
        ) : null}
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

/**
 * Rounded-card list body container with uniform 8px inset so card text (`+10px` row padding = `18px`)
 * aligns optically with the `10px`-inset header search input above.
 */
export function MasterListBody({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className={cn("p-2", className)} data-slot="master-list-body">
      {children}
    </div>
  );
}

/**
 * Borderless section header inside rounded-card MasterListPane queues (no floating `border-b`).
 */
export function MasterListGroupHeader({
  title,
  count,
  className,
}: {
  readonly title: React.ReactNode;
  readonly count?: number | undefined;
  readonly className?: string | undefined;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 px-2.5 pt-2.5 pb-1 first:pt-1",
        className,
      )}
      data-slot="master-list-group-header"
    >
      <span className="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
        {title}
      </span>
      {count !== undefined ? (
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
    </div>
  );
}

export type MasterListRowDensity = "compact" | "default" | "comfortable";
export type MasterListRowTone = "default" | "bulk" | "split" | "unread";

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
  readonly density?: MasterListRowDensity | undefined;
  readonly tone?: MasterListRowTone | undefined;
  readonly glideManaged?: boolean | undefined;
};

const ROW_DENSITY_CLASS: Readonly<Record<MasterListRowDensity, string>> = {
  compact: "gap-1 py-1.5",
  default: "gap-1 py-2",
  comfortable: "gap-1.5 py-2.5",
};

const ROW_TONE_CLASS: Readonly<Record<MasterListRowTone, string>> = {
  bulk: "bg-primary/[0.06] ring-1 ring-inset ring-primary/45",
  split: "bg-info/10 ring-1 ring-inset ring-info/35",
  unread: "bg-brand-subtle/25 hover:bg-brand-subtle/40",
  default: "",
};

function resolveMasterListRowSurfaceClass(
  tone: MasterListRowTone,
  selected: boolean,
  glideManaged: boolean,
): string {
  if (tone === "bulk") return ROW_TONE_CLASS.bulk;
  if (selected) return "bg-surface-active";
  if (tone !== "default") return ROW_TONE_CLASS[tone];
  return glideManaged
    ? "bg-transparent hover:bg-muted/45 in-data-[glide-visible=true]:hover:bg-transparent"
    : "bg-transparent hover:bg-muted/55";
}

/**
 * Restrained hairline between queue rows so Library / Inbox / Threads stop reading as one
 * featureless white slab (L1-02). Inset to the row's own horizontal padding so it never
 * clips the `rounded-md` selection/hover fill, absolutely positioned so it adds no layout
 * height (virtualised Inbox rows keep measuring exactly one row), and dropped on the last
 * row so a list never ends on a dangling line.
 */
const ROW_DIVIDER_CLASS =
  "relative after:pointer-events-none after:absolute after:inset-x-[var(--inkade-pad-row-x)] after:bottom-0 after:h-px after:bg-[var(--inkade-divider)] after:content-[''] last:after:hidden";

/**
 * Pure presentational rounded-card row for master-detail queues.
 * Owns surface fill states so consumers never override selection backgrounds via `cn()`.
 */
export function MasterListRow(props: MasterListRowProps): React.ReactElement {
  const {
    selected = false,
    density = "default",
    tone = "default",
    glideManaged = false,
    className,
    children,
  } = props;

  const surfaceClass = resolveMasterListRowSurfaceClass(tone, selected, glideManaged);

  const rowClassName = cn(
    "group flex w-full cursor-pointer flex-col rounded-md px-[var(--inkade-pad-row-x)] text-left transition-colors duration-[var(--duration-micro)]",
    ROW_DENSITY_CLASS[density],
    ROW_DIVIDER_CLASS,
    surfaceClass,
    className,
  );

  if (props.as === "div") {
    const {
      as: _as,
      selected: _selected,
      density: _density,
      tone: _tone,
      glideManaged: _glideManaged,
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
    density: _density,
    tone: _tone,
    glideManaged: _glideManaged,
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
