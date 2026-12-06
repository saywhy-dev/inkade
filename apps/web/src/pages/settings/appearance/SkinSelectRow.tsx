import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  type InkadeSkinId,
  isInkadeSkinId,
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  SettingRow,
  SKIN_DEFAULT_ICON_PACKS,
} from "@inkade/ui";
import { preloadIconPack } from "@inkade/ui/icons/packs";
import type React from "react";
import { useEffect } from "react";
import { useIconPackPreference, useUiSkinId } from "../../../features/shell/preferences-store.ts";
import { useHighlightedSettingId } from "../settings-search-context.tsx";
import type { SettingsTranslationKey } from "../types.ts";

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

const SKIN_META: Readonly<
  Record<
    InkadeSkinId,
    {
      readonly labelKey: SettingsTranslationKey;
      readonly tagKey: SettingsTranslationKey;
      readonly swatch: React.CSSProperties;
    }
  >
> = {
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

export interface SkinSelectRowProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function SkinSelectRow({ open, onOpenChange }: SkinSelectRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const { uiSkinId, previewUiSkinId, effectiveUiSkinId, setUiSkinId, setPreviewUiSkinId } =
    useUiSkinId();
  const { iconPackPreference } = useIconPackPreference();

  useEffect(() => {
    return () => {
      setPreviewUiSkinId(null);
    };
  }, [setPreviewUiSkinId]);

  const previewSkin = (skinId: InkadeSkinId): void => {
    if (iconPackPreference === "auto") {
      preloadIconPack(SKIN_DEFAULT_ICON_PACKS[skinId]);
    }
    setPreviewUiSkinId(skinId === uiSkinId ? null : skinId);
  };

  const renderSkinOption = (skinId: InkadeSkinId): React.ReactElement => {
    const meta = SKIN_META[skinId];
    return (
      <SelectItem
        className="h-9 min-h-9 py-0 font-sans text-xs leading-tight"
        data-skin-option={skinId}
        key={skinId}
        onFocus={() => previewSkin(skinId)}
        onPointerEnter={() => previewSkin(skinId)}
        value={skinId}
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
  };

  const effectiveMeta = SKIN_META[effectiveUiSkinId];

  return (
    <SettingRow
      badge={
        previewUiSkinId ? (
          <Badge data-testid="ui-skin-preview-badge" size="sm" variant="outline">
            {t("settings.uiSkinPreviewingBadge", { name: t(SKIN_META[previewUiSkinId].labelKey) })}
          </Badge>
        ) : null
      }
      description={t("settings.uiSkinDesc")}
      highlighted={highlightedSettingId === "ui-skin"}
      settingId="ui-skin"
      title={t("settings.uiSkinTitle")}
    >
      <Select<InkadeSkinId>
        onOpenChange={(nextOpen) => {
          onOpenChange(nextOpen);
          if (!nextOpen) setPreviewUiSkinId(null);
        }}
        onValueChange={(nextValue) => {
          if (isInkadeSkinId(nextValue)) {
            setUiSkinId(nextValue);
          }
        }}
        open={open}
        value={uiSkinId}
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
          className="w-80 max-h-[min(32rem,calc(100dvh-6rem))]"
          data-testid="ui-skin-select-popup"
          onPointerLeave={() => setPreviewUiSkinId(null)}
          side="bottom"
        >
          <SelectGroup>
            <SelectGroupLabel>{t("settings.uiSkinGroupStandard")}</SelectGroupLabel>
            {STANDARD_SKIN_IDS.map((skinId) => renderSkinOption(skinId))}
          </SelectGroup>
          <SelectSeparator />
          <SelectGroup>
            <SelectGroupLabel>{t("settings.uiSkinGroupExpressive")}</SelectGroupLabel>
            {EXPRESSIVE_SKIN_IDS.map((skinId) => renderSkinOption(skinId))}
          </SelectGroup>
        </SelectPopup>
      </Select>
    </SettingRow>
  );
}
