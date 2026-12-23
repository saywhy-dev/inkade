"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type { KubaiIconComponent } from "kubai-icons-react";
import ArchiveLayered from "kubai-icons-react/icons/archive";
import BookOpenLayered from "kubai-icons-react/icons/book-open";
import BookmarkLayered from "kubai-icons-react/icons/bookmark";
import BriefcaseLayered from "kubai-icons-react/icons/briefcase";
import CalendarDaysLayered from "kubai-icons-react/icons/calendar-days";
import Code2Layered from "kubai-icons-react/icons/code";
import CompassLayered from "kubai-icons-react/icons/compass";
import CpuLayered from "kubai-icons-react/icons/cpu";
import DatabaseLayered from "kubai-icons-react/icons/database";
import FileTextLayered from "kubai-icons-react/icons/file-text";
import FlaskConicalLayered from "kubai-icons-react/icons/flask";
import FolderLayered from "kubai-icons-react/icons/folder";
import GlobeLayered from "kubai-icons-react/icons/globe";
import HeartLayered from "kubai-icons-react/icons/heart";
import InboxLayered from "kubai-icons-react/icons/inbox";
import FolderKanbanLayered from "kubai-icons-react/icons/kanban";
import LayersLayered from "kubai-icons-react/icons/layers";
import LightbulbLayered from "kubai-icons-react/icons/lightbulb";
import RocketLayered from "kubai-icons-react/icons/rocket";
import ShieldLayered from "kubai-icons-react/icons/shield";
import SparklesLayered from "kubai-icons-react/icons/sparkles";
import StarLayered from "kubai-icons-react/icons/star";
import TagLayered from "kubai-icons-react/icons/tag";
import TerminalLayered from "kubai-icons-react/icons/terminal";
import ArchiveDuotone from "kubai-icons-react/duotone/icons/archive";
import BookOpenDuotone from "kubai-icons-react/duotone/icons/book-open";
import BookmarkDuotone from "kubai-icons-react/duotone/icons/bookmark";
import BriefcaseDuotone from "kubai-icons-react/duotone/icons/briefcase";
import CalendarDaysDuotone from "kubai-icons-react/duotone/icons/calendar-days";
import Code2Duotone from "kubai-icons-react/duotone/icons/code";
import CompassDuotone from "kubai-icons-react/duotone/icons/compass";
import CpuDuotone from "kubai-icons-react/duotone/icons/cpu";
import DatabaseDuotone from "kubai-icons-react/duotone/icons/database";
import FileTextDuotone from "kubai-icons-react/duotone/icons/file-text";
import FlaskConicalDuotone from "kubai-icons-react/duotone/icons/flask";
import FolderDuotone from "kubai-icons-react/duotone/icons/folder";
import GlobeDuotone from "kubai-icons-react/duotone/icons/globe";
import HeartDuotone from "kubai-icons-react/duotone/icons/heart";
import InboxDuotone from "kubai-icons-react/duotone/icons/inbox";
import FolderKanbanDuotone from "kubai-icons-react/duotone/icons/kanban";
import LayersDuotone from "kubai-icons-react/duotone/icons/layers";
import LightbulbDuotone from "kubai-icons-react/duotone/icons/lightbulb";
import RocketDuotone from "kubai-icons-react/duotone/icons/rocket";
import ShieldDuotone from "kubai-icons-react/duotone/icons/shield";
import SparklesDuotone from "kubai-icons-react/duotone/icons/sparkles";
import StarDuotone from "kubai-icons-react/duotone/icons/star";
import TagDuotone from "kubai-icons-react/duotone/icons/tag";
import TerminalDuotone from "kubai-icons-react/duotone/icons/terminal";
import React from "react";
import { useReducedMotion } from "../lib/use-reduced-motion.ts";
import { cn } from "../lib/utils.ts";
import {
  getSemanticHueEntry,
  SEMANTIC_HUES,
  SEMANTIC_PALETTE,
  type SemanticHue,
} from "../theme/semantic-palette.ts";
import { ColorSwatchPicker } from "./color-swatch-picker.tsx";

export type SpaceIconComponent = KubaiIconComponent;

export const SPACE_COLOR_NAMES = SEMANTIC_HUES;

export type SpaceColorName = SemanticHue;

export interface SpaceColorToken {
  readonly id: SpaceColorName;
  readonly iconText: string;
  readonly chipBg: string;
  readonly chipBorder: string;
  readonly dotBg: string;
  readonly oklchBase: string;
}

export const SPACE_COLOR_PALETTE: Readonly<Record<SpaceColorName, SpaceColorToken>> =
  SEMANTIC_PALETTE;

export function getSpaceColorToken(color?: string | null): SpaceColorToken {
  return getSemanticHueEntry(color);
}

export const SPACE_ICON_REGISTRY = {
  CalendarDays: CalendarDaysLayered,
  Inbox: InboxLayered,
  BookOpen: BookOpenLayered,
  FolderKanban: FolderKanbanLayered,
  Folder: FolderLayered,
  Rocket: RocketLayered,
  Cpu: CpuLayered,
  Sparkles: SparklesLayered,
  FlaskConical: FlaskConicalLayered,
  Code2: Code2Layered,
  FileText: FileTextLayered,
  Compass: CompassLayered,
  Layers: LayersLayered,
  Lightbulb: LightbulbLayered,
  Shield: ShieldLayered,
  Bookmark: BookmarkLayered,
  Briefcase: BriefcaseLayered,
  Globe: GlobeLayered,
  Archive: ArchiveLayered,
  Heart: HeartLayered,
  Star: StarLayered,
  Terminal: TerminalLayered,
  Database: DatabaseLayered,
  Tag: TagLayered,
} as const satisfies Readonly<Record<string, SpaceIconComponent>>;

export type SpaceIconName = keyof typeof SPACE_ICON_REGISTRY;

const SPACE_DUOTONE_REGISTRY: Readonly<Record<SpaceIconName, SpaceIconComponent>> = {
  CalendarDays: CalendarDaysDuotone,
  Inbox: InboxDuotone,
  BookOpen: BookOpenDuotone,
  FolderKanban: FolderKanbanDuotone,
  Folder: FolderDuotone,
  Rocket: RocketDuotone,
  Cpu: CpuDuotone,
  Sparkles: SparklesDuotone,
  FlaskConical: FlaskConicalDuotone,
  Code2: Code2Duotone,
  FileText: FileTextDuotone,
  Compass: CompassDuotone,
  Layers: LayersDuotone,
  Lightbulb: LightbulbDuotone,
  Shield: ShieldDuotone,
  Bookmark: BookmarkDuotone,
  Briefcase: BriefcaseDuotone,
  Globe: GlobeDuotone,
  Archive: ArchiveDuotone,
  Heart: HeartDuotone,
  Star: StarDuotone,
  Terminal: TerminalDuotone,
  Database: DatabaseDuotone,
  Tag: TagDuotone,
};

export const SPACE_ICON_NAMES = Object.keys(SPACE_ICON_REGISTRY) as readonly SpaceIconName[];

const EMOJI_LEADING_REGEX = /^[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u;

export function isEmojiIcon(icon?: string | null): boolean {
  if (!icon) return false;
  const trimmed = icon.trim();
  if (!trimmed || Object.hasOwn(SPACE_ICON_REGISTRY, trimmed)) return false;
  return EMOJI_LEADING_REGEX.test(trimmed);
}

export function resolveSpaceIconComponent(icon?: string | null): SpaceIconComponent {
  if (icon && Object.hasOwn(SPACE_ICON_REGISTRY, icon)) {
    return SPACE_ICON_REGISTRY[icon as SpaceIconName];
  }
  return FolderLayered;
}

function resolveSpaceDuotoneComponent(icon?: string | null): SpaceIconComponent {
  if (icon && Object.hasOwn(SPACE_DUOTONE_REGISTRY, icon)) {
    return SPACE_DUOTONE_REGISTRY[icon as SpaceIconName];
  }
  return FolderDuotone;
}

const SIZE_CLASS_MAP = {
  xs: "size-3.5",
  sm: "size-4",
  md: "size-4.5",
  lg: "size-5",
} as const;

const EMOJI_SIZE_CLASS_MAP = {
  xs: "text-xs leading-none",
  sm: "text-sm leading-none",
  md: "text-base leading-none",
  lg: "text-lg leading-none",
} as const;

export type SpaceIconSize = keyof typeof SIZE_CLASS_MAP | number;

export type SpaceIconTone = "tinted" | "mono" | "dot";

export interface SpaceIconProps {
  readonly icon?: string | null | undefined;
  readonly color?: string | null | undefined;
  readonly size?: SpaceIconSize | undefined;
  readonly tone?: SpaceIconTone | undefined;
  readonly withChip?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Renders a Space's curated Kubai animated icon (colorful layered for tinted/chip, duotone for mono) or leading emoji.
 */
export function SpaceIcon({
  icon,
  color,
  size = "sm",
  tone = "tinted",
  withChip = false,
  className,
}: SpaceIconProps): React.ReactElement {
  const reducedMotion = useReducedMotion();
  const token = getSpaceColorToken(color);
  const emoji = isEmojiIcon(icon) ? icon!.trim() : null;
  const isMono = tone === "mono";
  const IconComponent = isMono
    ? resolveSpaceDuotoneComponent(icon)
    : resolveSpaceIconComponent(icon);

  const isNumericSize = typeof size === "number";
  const iconStyle: React.CSSProperties | undefined = isNumericSize
    ? { width: size, height: size }
    : undefined;
  const iconSizeClass = isNumericSize ? undefined : SIZE_CLASS_MAP[size];

  const glyph = emoji ? (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center",
        isNumericSize ? undefined : EMOJI_SIZE_CLASS_MAP[size],
        !withChip && className,
      )}
      data-slot="space-icon-emoji"
      style={isNumericSize ? { fontSize: Math.max(12, Math.round(size * 0.85)), lineHeight: 1 } : undefined}
    >
      {emoji}
    </span>
  ) : tone === "dot" && !withChip ? (
    <span
      aria-hidden="true"
      className={cn("inline-block size-1.5 shrink-0 rounded-full", token.dotBg, className)}
      data-color={token.id}
      data-slot="space-icon-dot"
    />
  ) : (
    <IconComponent
      aria-hidden="true"
      className={cn(
        "shrink-0",
        iconSizeClass,
        isMono ? "text-muted-foreground" : token.iconText,
        !withChip && className,
      )}
      data-slot="space-icon-svg"
      size={isNumericSize ? size : 16}
      trigger={reducedMotion ? "none" : "parent"}
      {...(iconStyle ? { style: iconStyle } : {})}
      {...(isMono ? {} : { variant: "color" as const })}
    />
  );

  if (!withChip) {
    return glyph;
  }

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md border p-1",
        token.chipBg,
        token.chipBorder,
        className,
      )}
      data-slot="space-icon-chip"
    >
      {glyph}
    </span>
  );
}

export interface SpaceColorBadgeProps {
  readonly color?: string | null | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly className?: string | undefined;
}

export function SpaceColorBadge({
  color,
  size = "sm",
  className,
}: SpaceColorBadgeProps): React.ReactElement {
  const token = getSpaceColorToken(color);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block shrink-0 rounded-full",
        size === "sm" ? "size-2" : "size-2.5",
        token.dotBg,
        className,
      )}
      data-color={token.id}
      data-slot="space-color-badge"
    />
  );
}

const SPACE_COLOR_LABEL_KEYS = {
  indigo: "common.spaceColorIndigo",
  blue: "common.spaceColorBlue",
  teal: "common.spaceColorTeal",
  emerald: "common.spaceColorEmerald",
  amber: "common.spaceColorAmber",
  orange: "common.spaceColorOrange",
  rose: "common.spaceColorRose",
  pink: "common.spaceColorPink",
  violet: "common.spaceColorViolet",
  slate: "common.spaceColorSlate",
} as const satisfies Record<SpaceColorName, string>;

const SPACE_ICON_LABEL_KEYS = {
  CalendarDays: "common.spaceIconCalendarDays",
  Inbox: "common.spaceIconInbox",
  BookOpen: "common.spaceIconBookOpen",
  FolderKanban: "common.spaceIconFolderKanban",
  Folder: "common.spaceIconFolder",
  Rocket: "common.spaceIconRocket",
  Cpu: "common.spaceIconCpu",
  Sparkles: "common.spaceIconSparkles",
  FlaskConical: "common.spaceIconFlaskConical",
  Code2: "common.spaceIconCode2",
  FileText: "common.spaceIconFileText",
  Compass: "common.spaceIconCompass",
  Layers: "common.spaceIconLayers",
  Lightbulb: "common.spaceIconLightbulb",
  Shield: "common.spaceIconShield",
  Bookmark: "common.spaceIconBookmark",
  Briefcase: "common.spaceIconBriefcase",
  Globe: "common.spaceIconGlobe",
  Archive: "common.spaceIconArchive",
  Heart: "common.spaceIconHeart",
  Star: "common.spaceIconStar",
  Terminal: "common.spaceIconTerminal",
  Database: "common.spaceIconDatabase",
  Tag: "common.spaceIconTag",
} as const satisfies Record<SpaceIconName, string>;

export interface SpaceIconPickerProps {
  readonly icon?: string | null | undefined;
  readonly color?: string | null | undefined;
  readonly onIconChange: (icon: SpaceIconName) => void;
  readonly onColorChange: (color: SpaceColorName) => void;
  readonly iconLabel?: React.ReactNode | undefined;
  readonly colorLabel?: React.ReactNode | undefined;
  readonly colorLabels?: Partial<Record<SpaceColorName, string>> | undefined;
  readonly iconLabels?: Partial<Record<SpaceIconName, string>> | undefined;
  readonly className?: string | undefined;
}

/**
 * Interactive Space color swatch row + 24-icon grid selector.
 * Falls back to @inkade/i18n labels when explicit label overrides are omitted.
 */
export function SpaceIconPicker({
  icon,
  color,
  onIconChange,
  onColorChange,
  iconLabel,
  colorLabel,
  colorLabels,
  iconLabels,
  className,
}: SpaceIconPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const reducedMotion = useReducedMotion();
  const activeColor = getSpaceColorToken(color);
  const activeIconName: string = icon && Object.hasOwn(SPACE_ICON_REGISTRY, icon) ? icon : "Folder";

  return (
    <div className={cn("flex flex-col gap-3", className)} data-slot="space-icon-picker">
      <div className="flex flex-col gap-1.5">
        {colorLabel ? (
          <div className="text-xs font-medium text-muted-foreground">{colorLabel}</div>
        ) : null}
        <ColorSwatchPicker
          ariaLabel={typeof colorLabel === "string" ? colorLabel : t("dialogs.spaceColorLabel")}
          onChange={onColorChange}
          options={SPACE_COLOR_NAMES.map((colorName) => ({
            value: colorName,
            label: colorLabels?.[colorName] ?? t(SPACE_COLOR_LABEL_KEYS[colorName]),
            swatchClassName: SPACE_COLOR_PALETTE[colorName].dotBg,
            dataColor: colorName,
          }))}
          value={activeColor.id}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        {iconLabel ? (
          <div className="text-xs font-medium text-muted-foreground">{iconLabel}</div>
        ) : null}
        <div className="grid grid-cols-8 gap-1" role="group">
          {SPACE_ICON_NAMES.map((iconName) => {
            const IconItem = SPACE_ICON_REGISTRY[iconName];
            const selected = activeIconName === iconName;
            const accessibleIconLabel = iconLabels?.[iconName] ?? t(SPACE_ICON_LABEL_KEYS[iconName]);
            return (
              <button
                aria-label={accessibleIconLabel}
                aria-pressed={selected}
                className={cn(
                  "inline-flex size-8 cursor-pointer items-center justify-center rounded-md border transition-colors duration-[var(--duration-quick)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]",
                  selected
                    ? cn(activeColor.chipBg, activeColor.chipBorder, activeColor.iconText)
                    : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
                data-icon={iconName}
                data-kubai-trigger=""
                key={iconName}
                onClick={() => onIconChange(iconName)}
                title={accessibleIconLabel}
                type="button"
              >
                <IconItem
                  className="size-4.5"
                  size={18}
                  trigger={reducedMotion ? "none" : "parent"}
                  variant="color"
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
