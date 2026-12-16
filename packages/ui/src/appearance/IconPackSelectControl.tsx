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
import { SparklesIcon } from "../icons/index.ts";
import {
  INKADE_ICON_PACK_IDS,
  isInkadeIconPackPreference,
} from "../icons/icon-packs-meta.ts";
import type { InkadeIconPackId, InkadeIconPackPreference } from "../icons/icon-types.ts";
import { preloadIconPack } from "../icons/packs.tsx";
import { SELECT_POPUP_LIST_STYLE } from "./SkinSelectControl.tsx";

type IconPackSettingsKey =
  | "settings.iconPackSolarLinear"
  | "settings.iconPackTagSolarLinear"
  | "settings.iconPackSolarDuotone"
  | "settings.iconPackTagSolarDuotone"
  | "settings.iconPackLucide"
  | "settings.iconPackTagLucide"
  | "settings.iconPackPhosphor"
  | "settings.iconPackTagPhosphor"
  | "settings.iconPackPixel"
  | "settings.iconPackTagPixel";

export interface IconPackMetaEntry {
  readonly labelKey: IconPackSettingsKey;
  readonly tagKey: IconPackSettingsKey;
  readonly swatch: React.CSSProperties;
}

export const INKADE_ICON_PACK_META: Readonly<Record<InkadeIconPackId, IconPackMetaEntry>> = {
  "solar-linear": {
    labelKey: "settings.iconPackSolarLinear",
    tagKey: "settings.iconPackTagSolarLinear",
    swatch: { backgroundColor: "#334155" },
  },
  "solar-duotone": {
    labelKey: "settings.iconPackSolarDuotone",
    tagKey: "settings.iconPackTagSolarDuotone",
    swatch: { background: "linear-gradient(135deg, #3b82f6 50%, #93c5fd 50%)" },
  },
  lucide: {
    labelKey: "settings.iconPackLucide",
    tagKey: "settings.iconPackTagLucide",
    swatch: { backgroundColor: "#5e6ad2" },
  },
  phosphor: {
    labelKey: "settings.iconPackPhosphor",
    tagKey: "settings.iconPackTagPhosphor",
    swatch: { backgroundColor: "#16a34a" },
  },
  pixel: {
    labelKey: "settings.iconPackPixel",
    tagKey: "settings.iconPackTagPixel",
    swatch: {
      background: "linear-gradient(135deg, #000080 50%, #008080 50%)",
      borderRadius: "1px",
    },
  },
};

export interface IconPackSelectControlProps {
  readonly value: InkadeIconPackPreference;
  readonly previewValue?: InkadeIconPackPreference | null | undefined;
  readonly recommendedPackId: InkadeIconPackId;
  readonly onChange: (nextPref: InkadeIconPackPreference) => void;
  readonly onPreviewChange?: ((nextPreview: InkadeIconPackPreference | null) => void) | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly highlighted?: boolean | undefined;
  readonly settingId?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export function IconPackSelectControl({
  value,
  previewValue = null,
  recommendedPackId,
  onChange,
  onPreviewChange,
  open,
  onOpenChange,
  highlighted = false,
  settingId = "icon-pack",
  disabled = false,
}: IconPackSelectControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  useEffect(() => {
    return () => {
      onPreviewChange?.(null);
    };
  }, [onPreviewChange]);

  const previewPreference = (next: InkadeIconPackPreference): void => {
    if (disabled) return;
    const targetPackId = next === "auto" ? recommendedPackId : next;
    preloadIconPack(targetPackId);
    onPreviewChange?.(next === value ? null : next);
  };

  const resolvePreferenceLabel = (pref: InkadeIconPackPreference): string => {
    if (pref === "auto") {
      return t("settings.iconPackAuto");
    }
    return t(INKADE_ICON_PACK_META[pref].labelKey);
  };

  const effectivePref = previewValue ?? value;
  const effectivePackId = effectivePref === "auto" ? recommendedPackId : effectivePref;
  const recommendedLabel = t(INKADE_ICON_PACK_META[recommendedPackId].labelKey);
  const effectiveMeta = INKADE_ICON_PACK_META[effectivePackId];

  const renderBadgeNode = (): React.ReactNode => {
    if (previewValue) {
      return (
        <Badge data-testid="icon-pack-preview-badge" size="sm" variant="outline">
          {t("settings.iconPackPreviewingBadge", {
            name: resolvePreferenceLabel(previewValue),
          })}
        </Badge>
      );
    }
    if (value === "auto") {
      return (
        <Badge data-testid="icon-pack-auto-badge" size="sm" variant="secondary">
          {t("settings.iconPackActiveAutoBadge", { name: recommendedLabel })}
        </Badge>
      );
    }
    return null;
  };

  return (
    <SettingRow
      badge={renderBadgeNode()}
      description={t("settings.iconPackDesc")}
      highlighted={highlighted}
      settingId={settingId}
      title={t("settings.iconPackTitle")}
    >
      <Select<InkadeIconPackPreference>
        disabled={disabled}
        onOpenChange={(nextOpen) => {
          onOpenChange(nextOpen);
          if (!nextOpen) onPreviewChange?.(null);
        }}
        onValueChange={(nextValue) => {
          if (isInkadeIconPackPreference(nextValue)) {
            onChange(nextValue);
          }
        }}
        open={open}
        value={value}
      >
        <SelectTrigger
          aria-label={t("settings.iconPackSelectAria")}
          className="h-7! min-h-7! w-52"
          data-testid="icon-pack-select-trigger"
          size="sm"
        >
          <SelectValue>
            <span className="inline-flex min-w-0 items-center gap-2">
              {effectivePref === "auto" ? (
                <SparklesIcon className="size-3.5 shrink-0 text-primary" />
              ) : (
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full border border-border/80"
                  style={effectiveMeta.swatch}
                />
              )}
              <span className="truncate">{resolvePreferenceLabel(effectivePref)}</span>
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup
          align="end"
          alignItemWithTrigger={false}
          className="w-80"
          data-testid="icon-pack-select-popup"
          onPointerLeave={() => onPreviewChange?.(null)}
          side="bottom"
          style={SELECT_POPUP_LIST_STYLE}
        >
          <SelectGroup>
            <SelectGroupLabel>{t("settings.iconPackGroupAuto")}</SelectGroupLabel>
            <SelectItem
              className="h-9 min-h-9 py-0 font-sans text-xs leading-tight"
              data-icon-pack-option="auto"
              onFocus={() => previewPreference("auto")}
              onPointerEnter={() => previewPreference("auto")}
              value="auto"
            >
              <span className="flex w-full min-w-0 items-center gap-2">
                <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                <span className="truncate font-medium">{t("settings.iconPackAuto")}</span>
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {t("settings.iconPackAutoTag", { name: recommendedLabel })}
                </span>
              </span>
            </SelectItem>
          </SelectGroup>
          <SelectSeparator />
          <SelectGroup>
            <SelectGroupLabel>{t("settings.iconPackGroupManual")}</SelectGroupLabel>
            {INKADE_ICON_PACK_IDS.map((packId) => {
              const meta = INKADE_ICON_PACK_META[packId];
              return (
                <SelectItem
                  className="h-9 min-h-9 py-0 font-sans text-xs leading-tight"
                  data-icon-pack-option={packId}
                  key={packId}
                  onFocus={() => previewPreference(packId)}
                  onPointerEnter={() => previewPreference(packId)}
                  value={packId}
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="size-2.5 shrink-0 rounded-full border border-border/80"
                      style={meta.swatch}
                    />
                    <span className="truncate font-medium">{t(meta.labelKey)}</span>
                    <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                      {t(meta.tagKey)}
                    </span>
                  </span>
                </SelectItem>
              );
            })}
          </SelectGroup>
        </SelectPopup>
      </Select>
    </SettingRow>
  );
}
