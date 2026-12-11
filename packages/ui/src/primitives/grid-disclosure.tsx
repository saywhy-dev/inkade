"use client";

import type * as React from "react";
import { cn } from "../lib/utils.ts";

export type GridDisclosureDuration = "quick" | "fast";

const DISCLOSURE_DURATION_CLASS: Readonly<Record<GridDisclosureDuration, string>> = {
  quick: "duration-[var(--duration-quick)]",
  fast: "duration-[var(--duration-fast)]",
};

export interface GridDisclosureProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly open: boolean;
  readonly duration?: GridDisclosureDuration | undefined;
  readonly children: React.ReactNode;
}

/**
 * Smooth height-and-opacity disclosure driven by CSS Grid `0fr <-> 1fr` track sizing.
 * Closed subtrees are marked `inert` so hidden controls never trap keyboard focus.
 */
export function GridDisclosure({
  open,
  duration = "fast",
  className,
  children,
  style,
  ...props
}: GridDisclosureProps): React.ReactElement {
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
        DISCLOSURE_DURATION_CLASS[duration],
        className,
      )}
      data-open={open ? "true" : "false"}
      data-slot="grid-disclosure"
      style={{
        gridTemplateRows: open ? "1fr" : "0fr",
        opacity: open ? 1 : 0,
        ...style,
      }}
      {...props}
    >
      <div
        aria-hidden={!open || undefined}
        className="min-h-0 overflow-hidden"
        data-slot="grid-disclosure-inner"
        inert={!open ? true : undefined}
      >
        {children}
      </div>
    </div>
  );
}
