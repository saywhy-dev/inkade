"use client";

import type React from "react";
import { Fragment } from "react";
import { Kbd } from "@ctrl-ui/react/ui/kbd";
import { cn } from "../lib/utils.ts";

export type KbdChordSize = "sm" | "default" | "lg";

const SIZE_CLASS: Readonly<Record<KbdChordSize, string>> = {
  sm: "h-4 min-w-4 px-1 text-[10px]",
  default: "",
  lg: "h-6 min-w-6 px-1.5 text-xs",
};

export interface KbdChordGroupProps {
  readonly keys?: readonly string[] | undefined;
  /** Optional raw chord such as "⌘+K" or "⌘ K"; ignored when `keys` is given. */
  readonly chord?: string | undefined;
  readonly size?: KbdChordSize | undefined;
  readonly separator?: React.ReactNode;
  readonly className?: string | undefined;
}

function parseChord(chord: string): string[] {
  return chord
    .split(/\s*\+\s*|\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Renders a key chord as Control UI Kbd caps joined by a separator. */
export function KbdChordGroup({
  keys,
  chord,
  size = "default",
  separator = "+",
  className,
}: KbdChordGroupProps): React.ReactElement {
  const resolvedKeys = keys ?? (chord ? parseChord(chord) : []);

  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {resolvedKeys.map((key, index) => (
        <Fragment key={`${key}-${index}`}>
          {index > 0 ? (
            <span aria-hidden="true" className="text-[10px] text-muted-foreground">
              {separator}
            </span>
          ) : null}
          <Kbd className={cn(SIZE_CLASS[size], "font-mono")}>{key}</Kbd>
        </Fragment>
      ))}
    </span>
  );
}
