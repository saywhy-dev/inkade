"use client";

import type React from "react";
import { Fragment, useEffect, useState } from "react";
import { Kbd } from "@ctrl-ui/react/ui/kbd";
import { cn } from "../lib/utils.ts";

export type KbdChordSize = "sm" | "default" | "lg";
export type KbdPlatform = "mac" | "windows" | "linux";

const SIZE_CLASS: Readonly<Record<KbdChordSize, string>> = {
  sm: "inline-flex h-5 min-w-5 items-center justify-center px-1.5 text-[11px] leading-none",
  default: "inline-flex items-center justify-center leading-none",
  lg: "inline-flex h-6 min-w-6 items-center justify-center px-1.5 text-xs leading-none",
};

const COMPACT_SYMBOL_KEY_RE = /[⌘⇧⌥⌃⏎⌫⇥⎋↑↓←→]/;
const COMPACT_SYMBOL_TOKEN_RE = /([⌘⇧⌥⌃⏎⌫⇥⎋↑↓←→])/g;

const NON_MAC_KEY_LABELS: Readonly<Record<string, string>> = {
  "⌘": "Ctrl",
  cmd: "Ctrl",
  command: "Ctrl",
  meta: "Ctrl",
  "⌃": "Ctrl",
  "⌥": "Alt",
  opt: "Alt",
  option: "Alt",
  "⇧": "Shift",
  "⏎": "Enter",
  "⌫": "Backspace",
  "⇥": "Tab",
  "⎋": "Esc",
};

function detectKbdPlatform(): KbdPlatform {
  if (typeof navigator === "undefined") {
    return "linux";
  }
  const navWithUaData = navigator as Navigator & {
    readonly userAgentData?: { readonly platform?: string | undefined };
  };
  const hint = navWithUaData.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
  if (/mac|iphone|ipad/i.test(hint)) return "mac";
  if (/win/i.test(hint)) return "windows";
  return "linux";
}

function normalizeKeyForPlatform(key: string, platform: KbdPlatform): string {
  if (platform === "mac") return key;
  const trimmed = key.trim();
  const mapped = NON_MAC_KEY_LABELS[trimmed] ?? NON_MAC_KEY_LABELS[trimmed.toLowerCase()];
  return mapped ?? key;
}

export interface KbdChordGroupProps {
  readonly keys?: readonly string[] | undefined;
  /** Optional raw chord such as "⌘+K", "⌘ K", or compact macOS "⇧⌘K"; ignored when `keys` is given. */
  readonly chord?: string | undefined;
  readonly size?: KbdChordSize | undefined;
  readonly platform?: KbdPlatform | undefined;
  readonly separator?: React.ReactNode | undefined;
  readonly className?: string | undefined;
}

function parseChord(chord: string): { readonly parts: string[]; readonly isCompactMacSymbols: boolean } {
  const trimmed = chord.trim();
  if (!trimmed) return { parts: [], isCompactMacSymbols: false };
  if (trimmed === "+") return { parts: ["+"], isCompactMacSymbols: false };

  const hasExplicitJoiner = /[\s+]/.test(trimmed);
  // Protect a literal trailing '+' key (e.g. "⌘++" or "Ctrl + +") before splitting on '+' joiners.
  const LITERAL_PLUS_SENTINEL = "\uE000PLUS\uE000";
  const normalized = trimmed.replace(/(^|\s|\+)\s*\+$/u, `$1${LITERAL_PLUS_SENTINEL}`);
  const rawTokens = normalized
    .split(/\s*\+\s*|\s+/)
    .map((part) => (part === LITERAL_PLUS_SENTINEL ? "+" : part.trim()))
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

function expandKeyTokens(rawKeys: readonly string[]): {
  readonly parts: string[];
  readonly isCompactMacSymbols: boolean;
} {
  const parts: string[] = [];
  let sawCompactMac = false;
  for (const entry of rawKeys) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.length > 1 && (/[+\s]/.test(trimmed) || COMPACT_SYMBOL_KEY_RE.test(trimmed))) {
      const parsed = parseChord(trimmed);
      parts.push(...parsed.parts);
      if (parsed.isCompactMacSymbols) sawCompactMac = true;
    } else {
      parts.push(trimmed);
    }
  }
  return { parts, isCompactMacSymbols: sawCompactMac };
}

/** Renders a key chord as Control UI Kbd caps normalized for the active OS platform. */
export function KbdChordGroup({
  keys,
  chord,
  size = "default",
  platform,
  separator,
  className,
}: KbdChordGroupProps): React.ReactElement {
  const [detectedPlatform, setDetectedPlatform] = useState<KbdPlatform | null>(null);
  useEffect(() => {
    if (platform === undefined) {
      setDetectedPlatform(detectKbdPlatform());
    }
  }, [platform]);
  const resolvedPlatform: KbdPlatform = platform ?? detectedPlatform ?? "linux";
  let parsed: { readonly parts: string[]; readonly isCompactMacSymbols: boolean } | null = null;
  if (keys) {
    parsed = expandKeyTokens(keys);
  } else if (chord) {
    parsed = parseChord(chord);
  }
  const rawKeys = parsed?.parts ?? [];
  const resolvedKeys = rawKeys.map((key) => normalizeKeyForPlatform(key, resolvedPlatform));
  let effectiveSeparator: React.ReactNode = "+";
  if (separator !== undefined) {
    effectiveSeparator = separator;
  } else if (parsed?.isCompactMacSymbols && resolvedPlatform === "mac") {
    effectiveSeparator = null;
  }

  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {resolvedKeys.map((key, index) => (
        <Fragment key={`${key}-${index}`}>
          {index > 0 && effectiveSeparator ? (
            <span aria-hidden="true" className="text-[11px] text-muted-foreground">
              {effectiveSeparator}
            </span>
          ) : null}
          <Kbd className={SIZE_CLASS[size]}>{key}</Kbd>
        </Fragment>
      ))}
    </span>
  );
}
