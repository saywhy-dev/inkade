"use client";

import type React from "react";
import { cn } from "../lib/utils.ts";

export interface KeyValueRow {
  readonly id?: string | undefined;
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  readonly mono?: boolean | undefined;
  readonly spanFull?: boolean | undefined;
}

export interface KeyValueGridProps {
  readonly rows: readonly KeyValueRow[];
  readonly columns?: 1 | 2 | 3 | 4 | 5 | undefined;
  readonly variant?: "default" | "card" | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

const COLUMN_CLASS: Readonly<Record<1 | 2 | 3 | 4 | 5, string>> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
  5: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-5",
};

function getKeyValueRowBaseKey(row: KeyValueRow): string {
  if (row.id !== undefined && row.id.length > 0) return `id:${row.id}`;
  if (typeof row.label === "string" && row.label.length > 0) return `lbl:${row.label}`;
  return "kv-node";
}

/** Compact definition grid shared by security, thread and binding panels. */
export function KeyValueGrid({
  rows,
  columns = 2,
  variant = "default",
  className,
  testId,
}: KeyValueGridProps): React.ReactElement {
  const seenKeys = new Map<string, number>();
  const keyedRows = rows.map((row) => {
    const base = getKeyValueRowBaseKey(row);
    const occurrence = (seenKeys.get(base) ?? 0) + 1;
    seenKeys.set(base, occurrence);
    return {
      key: occurrence === 1 ? base : `${base}#${occurrence}`,
      row,
    };
  });

  return (
    <dl
      className={cn(
        "grid gap-x-4 gap-y-2.5",
        COLUMN_CLASS[columns],
        variant === "card" && "rounded-[var(--radius-panel)] border border-border/70 bg-card/60 p-3.5",
        className,
      )}
      data-testid={testId}
    >
      {keyedRows.map(({ key, row }) => (
        <div
          className={cn("flex min-w-0 flex-col gap-0.5", row.spanFull && "sm:col-span-full")}
          key={key}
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
