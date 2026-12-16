"use client";

import type React from "react";
import { cn } from "../lib/utils.ts";

export interface BoardTrackProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly children: React.ReactNode;
  readonly trackRef?: React.Ref<HTMLDivElement> | undefined;
}

/**
 * Horizontal scrolling swimlane track shared by Library and Tasks boards.
 */
export function BoardTrack({
  className,
  children,
  trackRef,
  ...props
}: BoardTrackProps): React.ReactElement {
  return (
    <div
      {...props}
      className={cn(
        "flex min-h-0 flex-1 snap-x snap-mandatory items-stretch gap-3 overflow-x-auto pb-1 sm:snap-none",
        className,
      )}
      data-slot="board-track"
      ref={trackRef}
    >
      {children}
    </div>
  );
}

export interface BoardLaneProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  readonly title: React.ReactNode;
  readonly count: number;
  readonly countLabel?: React.ReactNode | undefined;
  readonly emptyLabel?: React.ReactNode | undefined;
  readonly isEmpty?: boolean | undefined;
  readonly isDragOver?: boolean | undefined;
  readonly tintClassName?: string | undefined;
  readonly footer?: React.ReactNode | undefined;
  readonly laneRef?: React.Ref<HTMLElement> | undefined;
  readonly emptyRef?: React.Ref<HTMLDivElement> | undefined;
  readonly bodyRef?: React.Ref<HTMLDivElement> | undefined;
  readonly bodyClassName?: string | undefined;
  readonly children: React.ReactNode;
}

/**
 * Zero-business Kanban swimlane composite unifying width, header geometry, dividers,
 * card spacing, drag-over feedback, and optional footer across all board workspaces.
 */
export function BoardLane({
  title,
  count,
  countLabel,
  emptyLabel,
  isEmpty = false,
  isDragOver = false,
  tintClassName,
  footer,
  laneRef,
  emptyRef,
  bodyRef,
  className,
  bodyClassName,
  children,
  ...props
}: BoardLaneProps): React.ReactElement {
  return (
    <section
      {...props}
      className={cn(
        "flex h-full min-h-0 w-[82vw] max-w-[340px] flex-none snap-center flex-col overflow-hidden rounded-[var(--radius-panel)] border transition-colors duration-[var(--duration-micro)] sm:w-auto sm:min-w-[var(--inkade-board-lane-min)] sm:max-w-none sm:flex-1 sm:snap-align-none",
        isDragOver
          ? "border-primary/60 ring-1 ring-inset ring-primary/40"
          : (tintClassName ?? "border-border/75 bg-muted/25"),
        className,
      )}
      data-drag-over={isDragOver ? "true" : undefined}
      data-slot="board-lane"
      ref={laneRef}
    >
      <header
        className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-3"
        data-slot="board-lane-header"
      >
        <div className="flex min-w-0 items-center gap-2">{title}</div>
        <span
          className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
          data-slot="board-lane-count"
        >
          {countLabel ?? count}
        </span>
      </header>

      <div
        className={cn("flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2", bodyClassName)}
        data-slot="board-lane-body"
        ref={bodyRef}
      >
        {isEmpty && emptyLabel ? (
          <div
            className="flex flex-1 items-center justify-center rounded-md px-3 py-8 text-center text-xs text-muted-foreground"
            data-slot="board-lane-empty"
            ref={emptyRef}
          >
            {emptyLabel}
          </div>
        ) : (
          children
        )}
      </div>

      {footer ? (
        <div
          className="shrink-0 border-t border-[var(--inkade-divider)] p-2"
          data-slot="board-lane-footer"
        >
          {footer}
        </div>
      ) : null}
    </section>
  );
}
