"use client";

import type React from "react";
import { Fragment } from "react";
import { Kbd } from "@ctrl-ui/react/ui/kbd";
import { cn } from "../lib/utils.ts";

export type KbdChordSize = "sm" | "default" | "lg";

const SIZE_CLASS: Readonly<Record<KbdChordSize, string>> = {
  sm: "inline-flex h-5 min-w-5 items-center justify-center px-1.5 text-[11px] leading-none",
  default: "inline-flex items-center justify-center leading-none",
  lg: "inline-flex h-6 min-w-6 items-center justify-center px-1.5 text-xs leading-none",
};

const COMPACT_SYMBOL_KEY_RE = /[⌘⇧⌥⌃⏎⌫⇥⎋↑↓←→]/;
const COMPACT_SYMBOL_TOKEN_RE = /([⌘⇧⌥⌃⏎⌫⇥⎋↑↓←→])/g;

export interface KbdChordGroupProps {
  readonly keys?: readonly string[] | undefined;
  /** Optional raw chord such as "⌘+K", "⌘ K", or compact macOS "⇧⌘K"; ignored when `keys` is given. */
  readonly chord?: string | undefined;
  readonly size?: KbdChordSize | undefined;
  readonly separator?: React.ReactNode | undefined;
  readonly className?: string | undefined;
}

function parseChord(chord: string): { readonly parts: string[]; readonly isCompactMacSymbols: boolean } {
  const trimmed = chord.trim();
  if (!trimmed) return { parts: [], isCompactMacSymbols: false };

  const hasExplicitJoiner = /[\s+]/.test(trimmed);
  const rawTokens = trimmed
    .split(/\s*\+\s*|\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const parts: string[] = [];
  for (const token of rawTokens) {
    if (COMPACT_SYMBOL_KEY_RE.test(token) && token.length > 1) {
      for (const piece of token.split(COMPACT_SYMBOL_TOKEN_RE)) {
        if (piece) parts.push(piece);
      }
    } else {
      parts.push(token);
    }
  }

  return {
    parts,
    isCompactMacSymbols: !hasExplicitJoiner && parts.some((p) => COMPACT_SYMBOL_KEY_RE.test(p)),
  };
}

/** Renders a key chord as Control UI Kbd caps joined by an optional separator. */
export function KbdChordGroup({
  keys,
  chord,
  size = "default",
  separator,
  className,
}: KbdChordGroupProps): React.ReactElement {
  const parsed = chord && !keys ? parseChord(chord) : null;
  const resolvedKeys = keys ?? parsed?.parts ?? [];
  const effectiveSeparator =
    separator !== undefined ? separator : parsed?.isCompactMacSymbols ? null : "+";

  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {resolvedKeys.map((key, index) => (
        <Fragment key={`${key}-${index}`}>
          {index > 0 && effectiveSeparator ? (
            <span aria-hidden="true" className="text-[10px] text-muted-foreground">
              {effectiveSeparator}
            </span>
          ) : null}
          <Kbd className={SIZE_CLASS[size]}>{key}</Kbd>
        </Fragment>
      ))}
    </span>
  );
}
