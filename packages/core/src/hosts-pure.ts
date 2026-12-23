/**
 * Zod-free host primitives. Kept separate so lightweight/injected clients can consume
 * host constants and normalizers without evaluating the boundary Zod schemas.
 */
import { defineLiteralSet } from "./domain-literals.ts";

/** Valid host identifier slug: lowercase alphanumeric with `.`, `_`, or `-` separators. */
export const HOST_KIND_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export const DEFAULT_SERVER_PORT = 3456 as const;
export const DEFAULT_SERVER_URL = "http://127.0.0.1:3456" as const;

/** Default neutral host identifier when a thread binding is unclaimed or host-agnostic. */
export const DEFAULT_HOST_KIND = "any" as const;

/** Structural equivalent of the validated host slug (`z.infer<typeof adeKindSchema>`). */
export type AdeKind = string;

export const HOST_BADGE_TONES = /*#__PURE__*/ defineLiteralSet([
  "amber",
  "blue",
  "emerald",
  "violet",
  "rose",
]);

export type HostBadgeTone = (typeof HOST_BADGE_TONES.values)[number] | "slate";

const NEUTRAL_HOST_BADGE_TONE = "slate" as const;

/**
 * Normalize an arbitrary host input into a valid lowercase slug,
 * falling back to `DEFAULT_HOST_KIND` (`"any"`) when invalid or empty.
 * Mirrors `adeKindSchema.safeParse` exactly without requiring the zod runtime.
 */
export function parseAdeKind(raw: unknown): AdeKind | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 64 || !HOST_KIND_PATTERN.test(value)) return null;
  return value;
}

export function normalizeHostKind(raw: unknown): AdeKind {
  return parseAdeKind(raw) ?? DEFAULT_HOST_KIND;
}

/** Whether a host identifier represents an unclaimed / host-agnostic binding. */
export function isNeutralHostKind(kind: string | null | undefined): boolean {
  const normalized = (kind ?? "").trim().toLowerCase();
  return normalized === "" || normalized === "any" || normalized === "generic";
}

/** Format a host slug for UI display (e.g. `"claude-code"` -> `"Claude Code"`). */
export function formatHostDisplayName(
  kind: string | null | undefined,
  neutralLabel?: string,
): string {
  const normalized = (kind ?? "").trim().toLowerCase();
  if (!normalized || normalized === "any") {
    return neutralLabel ?? "Any";
  }
  if (normalized === "generic") {
    return neutralLabel ?? "Generic";
  }
  const parts = normalized.split(/[._-]+/).filter(Boolean);
  if (parts.length === 0) {
    return neutralLabel ?? "Any";
  }
  return parts
    .map((part) => {
      if (part.length <= 2 && /^[a-z]+$/.test(part)) {
        return part.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

/** Derive a deterministic 1-2 character badge monogram from a host slug. */
export function getHostInitials(kind: string | null | undefined): string {
  if (isNeutralHostKind(kind)) {
    return "AG";
  }
  const normalized = (kind ?? "").trim().toLowerCase();
  const parts = normalized.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = parts.at(0) ?? "";
    const second = parts.at(1) ?? "";
    return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
  }
  const single = parts[0] ?? normalized;
  if (single.length >= 2) {
    return single.slice(0, 2).toUpperCase();
  }
  return single.toUpperCase() || "AG";
}

/** Deterministically assign a visual badge tone for any host identifier. */
export function getHostBadgeTone(kind: string | null | undefined): HostBadgeTone {
  if (isNeutralHostKind(kind)) {
    return NEUTRAL_HOST_BADGE_TONE;
  }
  const normalized = (kind ?? "").trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return HOST_BADGE_TONES.values[hash % HOST_BADGE_TONES.values.length] ?? "amber";
}
