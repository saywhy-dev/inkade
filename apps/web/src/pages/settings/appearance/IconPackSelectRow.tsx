import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  INKADE_ICON_PACK_IDS,
  type InkadeIconPackId,
  type InkadeIconPackPreference,
  isInkadeIconPackPreference,
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  SettingRow,
} from "@inkade/ui";
import { SparklesIcon } from "@inkade/ui/icons";
import { preloadIconPack } from "@inkade/ui/icons/packs";
import type React from "react";
import { useEffect } from "react";
import { useIconPackPreference } from "../../../features/shell/preferences-store.ts";
import { useHighlightedSettingId } from "../settings-search-context.tsx";
import type { SettingsTranslationKey } from "../types.ts";

const ICON_PACK_META: Readonly<
  Record<
    InkadeIconPackId,
    {
      readonly labelKey: SettingsTranslationKey;
      readonly tagKey: SettingsTranslationKey;
      readonly swatch: React.CSSProperties;
    }
  >
> = {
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

export interface IconPackSelectRowProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function IconPackSelectRow({
  open,
  onOpenChange,
}: IconPackSelectRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const {
    iconPackPreference,
    previewIconPackPreference,
    effectiveIconPackPreference,
    recommendedIconPackId,
    effectiveIconPackId,
    setIconPackPreference,
    setPreviewIconPackPreference,
  } = useIconPackPreference();

  useEffect(() => {
    return () => {
      setPreviewIconPackPreference(null);
    };
  }, [setPreviewIconPackPreference]);

  const previewPreference = (next: InkadeIconPackPreference): void => {
    const targetPackId = next === "auto" ? recommendedIconPackId : next;
    preloadIconPack(targetPackId);
    setPreviewIconPackPreference(next === iconPackPreference ? null : next);
  };

  const resolvePreferenceLabel = (pref: InkadeIconPackPreference): string => {
    if (pref === "auto") {
      return t("settings.iconPackAuto");
    }
    return t(ICON_PACK_META[pref].labelKey);
  };

  const recommendedLabel = t(ICON_PACK_META[recommendedIconPackId].labelKey);
  const effectiveMeta = ICON_PACK_META[effectiveIconPackId];

  const renderBadgeNode = (): React.ReactNode => {
    if (previewIconPackPreference) {
      return (
        <Badge data-testid="icon-pack-preview-badge" size="sm" variant="outline">
          {t("settings.iconPackPreviewingBadge", {
            name: resolvePreferenceLabel(previewIconPackPreference),
          })}
        </Badge>
      );
    }
    if (iconPackPreference === "auto") {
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
      highlighted={highlightedSettingId === "icon-pack"}
      settingId="icon-pack"
      title={t("settings.iconPackTitle")}
    >
      <Select<InkadeIconPackPreference>
        onOpenChange={(nextOpen) => {
          onOpenChange(nextOpen);
          if (!nextOpen) setPreviewIconPackPreference(null);
        }}
        onValueChange={(nextValue) => {
          if (isInkadeIconPackPreference(nextValue)) {
            setIconPackPreference(nextValue);
          }
        }}
        open={open}
        value={iconPackPreference}
      >
        <SelectTrigger
          aria-label={t("settings.iconPackSelectAria")}
          className="h-7! min-h-7! w-52"
          data-testid="icon-pack-select-trigger"
          size="sm"
        >
          <SelectValue>
            <span className="inline-flex min-w-0 items-center gap-2">
              {effectiveIconPackPreference === "auto" ? (
                <SparklesIcon className="size-3.5 shrink-0 text-primary" />
              ) : (
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full border border-border/80"
                  style={effectiveMeta.swatch}
                />
              )}
              <span className="truncate">
                {resolvePreferenceLabel(effectiveIconPackPreference)}
              </span>
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup
          align="end"
          alignItemWithTrigger={false}
          className="w-80 max-h-[min(32rem,calc(100dvh-6rem))]"
          data-testid="icon-pack-select-popup"
          onPointerLeave={() => setPreviewIconPackPreference(null)}
          side="bottom"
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
              const meta = ICON_PACK_META[packId];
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
