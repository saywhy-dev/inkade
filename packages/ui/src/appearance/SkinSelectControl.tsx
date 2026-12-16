"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useEffect } from "react";
import { SettingRow } from "../composites/SettingRow.tsx";
import { Badge } from "../control-ui/adapters/inkade-badge.tsx";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../control-ui/adapters/inkade-select.tsx";
import { isInkadeSkinId, type InkadeSkinId } from "../control-ui/skin-ids.ts";
import { preloadControlUiSkinCss } from "../control-ui/skin-loader.ts";
import { SKIN_DEFAULT_ICON_PACKS } from "../icons/icon-packs-meta.ts";
import type { InkadeIconPackPreference } from "../icons/icon-types.ts";
import { preloadIconPack } from "../icons/packs.tsx";

/**
 * Control UI owns collision-aware popup list sizing in `@layer components`
 * (`popup-lists.css`: `max-block-size: min(var(--cui-popup-list-max-height, 20rem), var(--available-height))`
 * plus an internal scroll viewport). A Tailwind `max-h-*` utility lives in `@layer utilities`, so it wins the
 * cascade and hard-locks the list (512px), clipping the top of the popup on short viewports
 * (375x667: clipped 102px, no inner scrolling). Raise the clamp variable instead: wide screens stay roomy,
 * narrow screens shrink with `--available-height` and keep every option reachable by internal scrolling.
 */
export interface SelectPopupListStyle extends React.CSSProperties {
  readonly "--cui-popup-list-max-height": string;
}

export const SELECT_POPUP_LIST_STYLE: SelectPopupListStyle = {
  "--cui-popup-list-max-height": "32rem",
};

const STANDARD_SKIN_IDS: readonly InkadeSkinId[] = [
  "inkade",
  "minimal",
  "modern-apple",
  "linear",
];

const EXPRESSIVE_SKIN_IDS: readonly InkadeSkinId[] = [
  "sketch",
  "cuicui",
  "mastra",
  "rig",
  "xp",
  "windows-98",
];

type SettingsKey =
  | "settings.uiSkinInkade"
  | "settings.uiSkinTagInkade"
  | "settings.uiSkinMinimal"
  | "settings.uiSkinTagMinimal"
  | "settings.uiSkinModernApple"
  | "settings.uiSkinTagModernApple"
  | "settings.uiSkinLinear"
  | "settings.uiSkinTagLinear"
  | "settings.uiSkinSketch"
  | "settings.uiSkinTagSketch"
  | "settings.uiSkinCuicui"
  | "settings.uiSkinTagCuicui"
  | "settings.uiSkinMastra"
  | "settings.uiSkinTagMastra"
  | "settings.uiSkinRig"
  | "settings.uiSkinTagRig"
  | "settings.uiSkinXp"
  | "settings.uiSkinTagXp"
  | "settings.uiSkinWindows98"
  | "settings.uiSkinTagWindows98";

export interface SkinMetaEntry {
  readonly labelKey: SettingsKey;
  readonly tagKey: SettingsKey;
  readonly swatch: React.CSSProperties;
}

export const INKADE_SKIN_META: Readonly<Record<InkadeSkinId, SkinMetaEntry>> = {
  inkade: {
    labelKey: "settings.uiSkinInkade",
    tagKey: "settings.uiSkinTagInkade",
    swatch: { background: "linear-gradient(135deg, #18181b 50%, #e4e4e7 50%)" },
  },
  minimal: {
    labelKey: "settings.uiSkinMinimal",
    tagKey: "settings.uiSkinTagMinimal",
    swatch: { backgroundColor: "#334155" },
  },
  "modern-apple": {
    labelKey: "settings.uiSkinModernApple",
    tagKey: "settings.uiSkinTagModernApple",
    swatch: { backgroundColor: "#007aff" },
  },
  linear: {
    labelKey: "settings.uiSkinLinear",
    tagKey: "settings.uiSkinTagLinear",
    swatch: { backgroundColor: "#5e6ad2" },
  },
  sketch: {
    labelKey: "settings.uiSkinSketch",
    tagKey: "settings.uiSkinTagSketch",
    swatch: { background: "repeating-linear-gradient(-45deg, #334155 0 2px, #f8fafc 2px 4px)" },
  },
  cuicui: {
    labelKey: "settings.uiSkinCuicui",
    tagKey: "settings.uiSkinTagCuicui",
    swatch: { background: "linear-gradient(135deg, #38bdf8, #a855f7, #fb7185, #fb923c)" },
  },
  mastra: {
    labelKey: "settings.uiSkinMastra",
    tagKey: "settings.uiSkinTagMastra",
    swatch: { background: "linear-gradient(135deg, #09090b 55%, #ffffff 55%)" },
  },
  rig: {
    labelKey: "settings.uiSkinRig",
    tagKey: "settings.uiSkinTagRig",
    swatch: { backgroundColor: "#ea580c", borderRadius: "2px" },
  },
  xp: {
    labelKey: "settings.uiSkinXp",
    tagKey: "settings.uiSkinTagXp",
    swatch: { background: "linear-gradient(180deg, #245edb 50%, #3d9a3e 50%)" },
  },
  "windows-98": {
    labelKey: "settings.uiSkinWindows98",
    tagKey: "settings.uiSkinTagWindows98",
    swatch: { background: "linear-gradient(135deg, #000080 55%, #008080 55%)", borderRadius: "0px" },
  },
};

export interface SkinSelectControlProps {
  readonly value: InkadeSkinId;
  readonly previewValue?: InkadeSkinId | null | undefined;
  readonly iconPackPreference?: InkadeIconPackPreference | undefined;
  readonly onChange: (nextSkinId: InkadeSkinId) => void;
  readonly onPreviewChange?: ((nextPreview: InkadeSkinId | null) => void) | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly highlighted?: boolean | undefined;
  readonly settingId?: string | undefined;
  readonly disabled?: boolean | undefined;
}

function SkinOptionItem({
  skinId,
  label,
  tag,
  onPreview,
}: {
  readonly skinId: InkadeSkinId;
  readonly label: string;
  readonly tag: string;
  readonly onPreview: (skinId: InkadeSkinId) => void;
}): React.ReactElement {
  const meta = INKADE_SKIN_META[skinId];
  return (
    <SelectItem
      className="h-9 min-h-9 py-0 font-sans text-xs leading-tight"
      data-skin-option={skinId}
      onFocus={() => onPreview(skinId)}
      onPointerEnter={() => onPreview(skinId)}
      value={skinId}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2.5 shrink-0 rounded-full border border-border/80"
          style={meta.swatch}
        />
        <span className="truncate font-medium">{label}</span>
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{tag}</span>
      </span>
    </SelectItem>
  );
}

export function SkinSelectControl({
  value,
  previewValue = null,
  iconPackPreference = "auto",
  onChange,
  onPreviewChange,
  open,
  onOpenChange,
  highlighted = false,
  settingId = "ui-skin",
  disabled = false,
}: SkinSelectControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  useEffect(() => {
    return () => {
      onPreviewChange?.(null);
    };
  }, [onPreviewChange]);

  const previewSkin = (skinId: InkadeSkinId): void => {
    if (disabled) return;
    preloadControlUiSkinCss(skinId);
    if (iconPackPreference === "auto") {
      preloadIconPack(SKIN_DEFAULT_ICON_PACKS[skinId]);
    }
    onPreviewChange?.(skinId === value ? null : skinId);
  };

  const effectiveSkinId = previewValue ?? value;
  const effectiveMeta = INKADE_SKIN_META[effectiveSkinId];

  return (
    <SettingRow
      badge={
        previewValue ? (
          <Badge data-testid="ui-skin-preview-badge" size="sm" variant="outline">
            {t("settings.uiSkinPreviewingBadge", {
              name: t(INKADE_SKIN_META[previewValue].labelKey),
            })}
          </Badge>
        ) : null
      }
      description={t("settings.uiSkinDesc")}
      highlighted={highlighted}
      settingId={settingId}
      title={t("settings.uiSkinTitle")}
    >
      <Select<InkadeSkinId>
        disabled={disabled}
        onOpenChange={(nextOpen) => {
          onOpenChange(nextOpen);
          if (!nextOpen) onPreviewChange?.(null);
        }}
        onValueChange={(nextValue) => {
          if (isInkadeSkinId(nextValue)) {
            preloadControlUiSkinCss(nextValue);
            onChange(nextValue);
          }
        }}
        open={open}
        value={value}
      >
        <SelectTrigger
          aria-label={t("settings.uiSkinSelectAria")}
          className="h-7! min-h-7! w-52"
          data-testid="ui-skin-select-trigger"
          size="sm"
        >
          <SelectValue>
            <span className="inline-flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full border border-border/80"
                style={effectiveMeta.swatch}
              />
              <span className="truncate">{t(effectiveMeta.labelKey)}</span>
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup
          align="end"
          alignItemWithTrigger={false}
          className="w-80"
          data-testid="ui-skin-select-popup"
          onPointerLeave={() => onPreviewChange?.(null)}
          side="bottom"
          style={SELECT_POPUP_LIST_STYLE}
        >
          <SelectGroup>
            <SelectGroupLabel>{t("settings.uiSkinGroupStandard")}</SelectGroupLabel>
            {STANDARD_SKIN_IDS.map((skinId) => (
              <SkinOptionItem
                key={skinId}
                label={t(INKADE_SKIN_META[skinId].labelKey)}
                onPreview={previewSkin}
                skinId={skinId}
                tag={t(INKADE_SKIN_META[skinId].tagKey)}
              />
            ))}
          </SelectGroup>
          <SelectSeparator />
          <SelectGroup>
            <SelectGroupLabel>{t("settings.uiSkinGroupExpressive")}</SelectGroupLabel>
            {EXPRESSIVE_SKIN_IDS.map((skinId) => (
              <SkinOptionItem
                key={skinId}
                label={t(INKADE_SKIN_META[skinId].labelKey)}
                onPreview={previewSkin}
                skinId={skinId}
                tag={t(INKADE_SKIN_META[skinId].tagKey)}
              />
            ))}
          </SelectGroup>
        </SelectPopup>
      </Select>
    </SettingRow>
  );
}
