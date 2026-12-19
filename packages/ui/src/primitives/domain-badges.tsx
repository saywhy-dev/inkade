"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { BookmarkIcon, FileTextIcon } from "../icons/index.ts";
import type React from "react";
import {
  HostBrandIcon,
  type HostBadgeTone,
  normalizeHostSlug,
  resolveHostBrand,
} from "../icons/host-registry.tsx";
import { ListTreeIcon } from "../icons/SolarCustomIcons.tsx";
import { cn } from "../lib/utils.ts";
import { SEMANTIC_PALETTE } from "../theme/semantic-palette.ts";
import { StatusDot } from "./status-dot.tsx";

export type UiDocumentKind = "outline" | "article" | "clip";
export type UiHostBadgeTone = HostBadgeTone;

const UI_HOST_BADGE_TONES = [
  "amber",
  "blue",
  "emerald",
  "violet",
  "rose",
] as const;

type IconComponentType = React.ComponentType<{
  readonly className?: string | undefined;
  readonly "aria-hidden"?: boolean | "true" | "false" | undefined;
}>;

const DOCUMENT_KIND_STYLES: Readonly<
  Record<UiDocumentKind, { readonly icon: IconComponentType; readonly className: string }>
> = {
  outline: {
    icon: ListTreeIcon,
    className: SEMANTIC_PALETTE.indigo.iconText,
  },
  article: {
    icon: FileTextIcon,
    className: SEMANTIC_PALETTE.amber.iconText,
  },
  clip: {
    icon: BookmarkIcon,
    className: SEMANTIC_PALETTE.teal.iconText,
  },
};

export interface DocumentKindIconProps {
  readonly kind: UiDocumentKind;
  readonly size?: "xs" | "sm" | "md" | undefined;
  readonly className?: string | undefined;
}

export function DocumentKindIcon({
  kind,
  size = "sm",
  className,
}: DocumentKindIconProps): React.ReactElement {
  const entry = DOCUMENT_KIND_STYLES[kind];
  const Icon = entry.icon;
  const sizeClass =
    size === "xs" ? "size-3.5" : size === "md" ? "size-4.5" : "size-4";

  return (
    <Icon
      aria-hidden="true"
      className={cn("shrink-0", sizeClass, entry.className, className)}
      data-kind={kind}
      data-slot="document-kind-icon"
    />
  );
}

export interface HostToneStyle {
  readonly badgeClass: string;
  readonly dotClass: string;
  readonly pillClass: string;
}

const HOST_TONES: readonly UiHostBadgeTone[] = [
  "blue",
  "emerald",
  "violet",
  "amber",
  "rose",
  "slate",
];

export const HOST_TONE_STYLES: Readonly<Record<UiHostBadgeTone, HostToneStyle>> =
  Object.fromEntries(
    HOST_TONES.map((hue) => [
      hue,
      {
        badgeClass: SEMANTIC_PALETTE[hue].hostBadgeClass,
        dotClass: SEMANTIC_PALETTE[hue].dotBg,
        pillClass: SEMANTIC_PALETTE[hue].hostPillClass,
      },
    ]),
  ) as Readonly<Record<UiHostBadgeTone, HostToneStyle>>;

function isNeutralUiHostSlug(kind: string | null | undefined): boolean {
  const normalized = normalizeHostSlug(kind);
  return normalized === "any" || normalized === "generic";
}

function resolveUiHostBadgeTone(kind: string | null | undefined): UiHostBadgeTone {
  const brand = resolveHostBrand(kind);
  if (brand) {
    return brand.tone;
  }
  if (isNeutralUiHostSlug(kind)) {
    return "slate";
  }
  const normalized = normalizeHostSlug(kind);
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return UI_HOST_BADGE_TONES[hash % UI_HOST_BADGE_TONES.length]!;
}

export function getHostToneStyle(kind: string | null | undefined): HostToneStyle {
  return HOST_TONE_STYLES[resolveUiHostBadgeTone(kind)];
}

function formatUiHostDisplayName(
  kind: string | null | undefined,
  labels: { readonly anyLabel: string; readonly genericLabel: string },
): string {
  const normalized = normalizeHostSlug(kind);
  if (normalized === "any") return labels.anyLabel;
  if (normalized === "generic") return labels.genericLabel;
  const parts = normalized.split(/[._-]+/).filter(Boolean);
  if (parts.length === 0) return labels.anyLabel;
  return parts
    .map((part) => {
      if (part.length <= 2 && /^[a-z]+$/.test(part)) {
        return part.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

export interface AdePlatformBadgeProps {
  readonly kind: string;
  readonly label?: string | undefined;
  readonly tone?: UiHostBadgeTone | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly className?: string | undefined;
}

export function AdePlatformBadge({
  kind,
  label,
  tone,
  size = "sm",
  className,
}: AdePlatformBadgeProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const style = tone ? HOST_TONE_STYLES[tone] : getHostToneStyle(kind);
  const resolvedLabel =
    label ??
    formatUiHostDisplayName(kind, {
      anyLabel: t("common.adeAny"),
      genericLabel: t("common.adeGeneric"),
    });
  const hasBrandLogo = resolveHostBrand(kind) !== null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-[var(--nest-radius,var(--pill-radius))] border font-medium leading-none whitespace-nowrap",
        size === "sm"
          ? "h-[var(--inkade-pill-h-compact)] px-1.5 text-[length:var(--inkade-pill-text)]"
          : "h-[var(--inkade-pill-h)] px-2 text-[length:var(--inkade-pill-text)]",
        style.badgeClass,
        className,
      )}
      data-ade-kind={kind}
      data-slot="ade-platform-badge"
    >
      {hasBrandLogo ? (
        <HostBrandIcon className="size-3 shrink-0" kind={kind} variant="mono" />
      ) : (
        <StatusDot className={style.dotClass} size="xs" />
      )}
      <span>{resolvedLabel}</span>
    </span>
  );
}
