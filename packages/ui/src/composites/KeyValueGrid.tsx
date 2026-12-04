"use client";

import type React from "react";
import { cn } from "../lib/utils.ts";

export interface KeyValueRow {
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  readonly mono?: boolean | undefined;
  readonly spanFull?: boolean | undefined;
}

export interface KeyValueGridProps {
  readonly rows: readonly KeyValueRow[];
  readonly columns?: 1 | 2 | 3 | 4 | undefined;
  readonly variant?: "default" | "card" | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

const COLUMN_CLASS: Readonly<Record<1 | 2 | 3 | 4, string>> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
};

/** Compact definition grid shared by security, thread and binding panels. */
export function KeyValueGrid({
  rows,
  columns = 2,
  variant = "default",
  className,
  testId,
}: KeyValueGridProps): React.ReactElement {
  return (
    <dl
      className={cn(
        "grid gap-x-4 gap-y-2.5",
        COLUMN_CLASS[columns],
        variant === "card" && "rounded-lg border border-border/70 bg-card/60 p-3.5",
        className,
      )}
      data-testid={testId}
    >
      {rows.map((row, index) => (
        <div
          className={cn("flex min-w-0 flex-col gap-0.5", row.spanFull && "sm:col-span-full")}
          key={index}
        >
          <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {row.label}
          </dt>
          <dd
            className={cn(
              "min-w-0 break-words text-sm text-foreground",
              row.mono && "break-all font-mono text-xs",
            )}
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
