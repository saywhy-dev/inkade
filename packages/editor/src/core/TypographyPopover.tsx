import type { ReaderTypographyPrefs } from "@inkade/core";
import {
  READER_FONT_FAMILIES,
  READER_FONT_SIZES,
  READER_MEASURES,
  READER_PAPER_MODES,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { TextFormatIcon } from "@inkade/ui/icons";
import type React from "react";
import { Button, cn, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import type { InkadeTranslate, InkadeTranslationKey } from "./editor-formatters.ts";

export type { ReaderTypographyPrefs };

export const DEFAULT_TYPOGRAPHY_PREFS: ReaderTypographyPrefs = {
  fontFamily: READER_FONT_FAMILIES.byKey.Sans,
  fontSize: READER_FONT_SIZES.byKey.Base,
  measure: READER_MEASURES.byKey.V72ch,
  paper: READER_PAPER_MODES.byKey.Default,
};

export interface TypographyPopoverProps {
  readonly value: ReaderTypographyPrefs;
  readonly onChange: (next: ReaderTypographyPrefs) => void;
  readonly className?: string | undefined;
}

interface OptionDescriptor<TId extends string> {
  readonly id: TId;
  readonly labelKey: InkadeTranslationKey;
  readonly previewClass?: string | undefined;
  readonly swatchClass?: string | undefined;
}

interface TypographyGroupSpec<K extends keyof ReaderTypographyPrefs> {
  readonly field: K;
  readonly labelKey: InkadeTranslationKey;
  readonly gridClass: string;
  readonly buttonClass: string;
  readonly options: readonly OptionDescriptor<ReaderTypographyPrefs[K]>[];
}

const TYPOGRAPHY_GROUPS: readonly [
  TypographyGroupSpec<"fontFamily">,
  TypographyGroupSpec<"fontSize">,
  TypographyGroupSpec<"measure">,
  TypographyGroupSpec<"paper">,
] = [
  {
    field: "fontFamily",
    labelKey: "reader.fontFamilyLabel",
    gridClass: "grid grid-cols-3 gap-1.5",
    buttonClass: "flex flex-col items-center justify-center gap-0.5 px-2 py-1.5 text-xs",
    options: [
      { id: READER_FONT_FAMILIES.byKey.Sans, labelKey: "reader.fontSans", previewClass: "font-sans" },
      { id: READER_FONT_FAMILIES.byKey.Serif, labelKey: "reader.fontSerif", previewClass: "font-serif" },
      { id: READER_FONT_FAMILIES.byKey.Mono, labelKey: "reader.fontMono", previewClass: "font-mono" },
    ],
  },
  {
    field: "fontSize",
    labelKey: "reader.fontSizeLabel",
    gridClass: "grid grid-cols-3 gap-1.5",
    buttonClass: "px-2 py-1 text-xs",
    options: [
      { id: READER_FONT_SIZES.byKey.Sm, labelKey: "reader.fontSizeSm" },
      { id: READER_FONT_SIZES.byKey.Base, labelKey: "reader.fontSizeBase" },
      { id: READER_FONT_SIZES.byKey.Lg, labelKey: "reader.fontSizeLg" },
    ],
  },
  {
    field: "measure",
    labelKey: "reader.measureLabel",
    gridClass: "grid grid-cols-2 gap-1.5",
    buttonClass: "whitespace-nowrap px-2 py-1 text-[11px]",
    options: [
      { id: READER_MEASURES.byKey.V65ch, labelKey: "reader.measureNarrow" },
      { id: READER_MEASURES.byKey.V72ch, labelKey: "reader.measureMedium" },
      { id: READER_MEASURES.byKey.V88ch, labelKey: "reader.measureWide" },
      { id: READER_MEASURES.byKey.Full, labelKey: "reader.measureFull" },
    ],
  },
  {
    field: "paper",
    labelKey: "reader.paperThemeLabel",
    gridClass: "grid grid-cols-2 gap-1.5",
    buttonClass: "flex items-center justify-center gap-2 px-2.5 py-1.5 text-xs",
    options: [
      {
        id: READER_PAPER_MODES.byKey.Default,
        labelKey: "reader.paperCrisp",
        swatchClass: "bg-[#ffffff] border-neutral-300 dark:bg-[#141517] dark:border-neutral-700",
      },
      {
        id: READER_PAPER_MODES.byKey.Sepia,
        labelKey: "reader.paperSepia",
        swatchClass: "bg-[#fbf8f1] border-[#d8cbb0] dark:bg-[#161411] dark:border-[#4b3e2b]",
      },
    ],
  },
];

function renderTypographyGroup<K extends keyof ReaderTypographyPrefs>(
  group: TypographyGroupSpec<K>,
  value: ReaderTypographyPrefs,
  onSelect: (field: K, val: ReaderTypographyPrefs[K]) => void,
  t: InkadeTranslate,
): React.ReactElement {
  return (
    <div className="flex flex-col gap-1.5" key={group.field}>
      <span className="text-[11px] font-medium text-muted-foreground">{t(group.labelKey)}</span>
      <div className={group.gridClass}>
        {group.options.map((opt) => {
          const active = value[group.field] === opt.id;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "rounded-md border transition-colors duration-[var(--duration-quick)]",
                group.buttonClass,
                active
                  ? "border-primary bg-primary/10 font-semibold text-foreground"
                  : "border-border/70 bg-muted/30 text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground",
              )}
              key={opt.id}
              onClick={() => onSelect(group.field, opt.id)}
              type="button"
            >
              {opt.previewClass && (
                <span className={cn("text-sm leading-none", opt.previewClass)}>
                  {t("reader.typographySampleGlyph")}
                </span>
              )}
              {opt.swatchClass && (
                <span className={cn("size-3.5 shrink-0 rounded-full border", opt.swatchClass)} />
              )}
              <span className={opt.previewClass ? "whitespace-nowrap text-[11px]" : undefined}>
                {t(opt.labelKey)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function TypographySettingsPanel({
  value,
  onChange,
}: Pick<TypographyPopoverProps, "value" | "onChange">): React.ReactElement {
  const { t } = useInkadeTranslation();

  const updateField = <K extends keyof ReaderTypographyPrefs>(
    key: K,
    nextVal: ReaderTypographyPrefs[K],
  ): void => {
    onChange({
      ...value,
      [key]: nextVal,
    });
  };

  return (
    <div className="flex flex-col gap-3.5" data-testid="typography-popover-panel">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">
          {t("reader.typographyPanelTitle")}
        </span>
        <Button
          onClick={() => onChange(DEFAULT_TYPOGRAPHY_PREFS)}
          size="xs"
          type="button"
          variant="ghost"
        >
          {t("reader.typographyReset")}
        </Button>
      </div>

      {renderTypographyGroup(TYPOGRAPHY_GROUPS[0], value, updateField, t)}
      {renderTypographyGroup(TYPOGRAPHY_GROUPS[1], value, updateField, t)}
      {renderTypographyGroup(TYPOGRAPHY_GROUPS[2], value, updateField, t)}
      {renderTypographyGroup(TYPOGRAPHY_GROUPS[3], value, updateField, t)}
    </div>
  );
}

export function TypographyPopover({
  value,
  onChange,
  className,
}: TypographyPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Popover>
      <PopoverTrigger
        aria-label={t("reader.typographyButtonAria")}
        className={cn(
          "inline-flex h-7 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 text-xs font-medium text-foreground/85 outline-none transition-colors duration-[var(--duration-quick)] hover:border-border hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          value.paper === READER_PAPER_MODES.byKey.Sepia &&
            "border-[#d7c9ab] bg-[#f4ecdb]/80 dark:border-[#3e3427] dark:bg-[#221d16]",
          className,
        )}
        data-testid="typography-popover-trigger"
        title={t("reader.typographyButtonTitle")}
      >
        <TextFormatIcon className="size-3.5" />
        <span>{t("reader.typographyButtonShort")}</span>
      </PopoverTrigger>

      <PopoverPopup align="end" className="w-[min(20rem,calc(100vw-2rem))] p-3.5" sideOffset={8}>
        <TypographySettingsPanel onChange={onChange} value={value} />
      </PopoverPopup>
    </Popover>
  );
}
