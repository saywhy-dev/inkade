import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Checkbox, cn, GridDisclosure } from "@inkade/ui/primitives";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { CLIP_MODES } from "../../shared/clipper-catalog.ts";
import type { ClipExtractionMode } from "../../shared/storage/types.ts";
import { TypedSelectField } from "../shared/TypedSelectField.tsx";

export function PopupAdvancedDisclosure({
  showAdvanced,
  advancedSummary,
  extractorName,
  draftRestored,
  clipMode,
  mirrorImages,
  saveSnapshot,
  appendToDaily,
  onToggleOpen,
  onChangeClipMode,
  onChangeMirrorImages,
  onChangeSaveSnapshot,
  onChangeAppendToDaily,
}: {
  readonly showAdvanced: boolean;
  readonly advancedSummary: string;
  readonly extractorName: string;
  readonly draftRestored: boolean;
  readonly clipMode: ClipExtractionMode;
  readonly mirrorImages: boolean;
  readonly saveSnapshot: boolean;
  readonly appendToDaily: boolean;
  readonly onToggleOpen: () => void;
  readonly onChangeClipMode: (mode: ClipExtractionMode) => void;
  readonly onChangeMirrorImages: (checked: boolean) => void;
  readonly onChangeSaveSnapshot: (checked: boolean) => void;
  readonly onChangeAppendToDaily: (checked: boolean) => void;
}) {
  const { t } = useInkadeTranslation();

  return (
    <>
      <button
        aria-expanded={showAdvanced}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/55 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        onClick={onToggleOpen}
        type="button"
      >
        <span className="truncate">{advancedSummary}</span>
        <AltArrowDownIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
            showAdvanced && "rotate-180",
          )}
        />
      </button>

      <GridDisclosure open={showAdvanced}>
        <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/25 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {t("clipper.extractorBadge", { name: extractorName })}
            </span>
            {draftRestored ? (
              <Badge size="sm" variant="secondary">
                {t("clipper.draftRestoredBadge")}
              </Badge>
            ) : null}
          </div>
          <TypedSelectField
            id="clip-mode"
            label={t("clipper.clipModeLabel")}
            labelClassName="text-[11.5px] text-muted-foreground"
            onChange={onChangeClipMode}
            options={CLIP_MODES}
            value={clipMode}
          />
          <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={mirrorImages}
                onCheckedChange={(checked) => onChangeMirrorImages(Boolean(checked))}
              />
              <span className="truncate">{t("clipper.mirrorImagesToggle")}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={saveSnapshot}
                onCheckedChange={(checked) => onChangeSaveSnapshot(Boolean(checked))}
              />
              <span className="truncate">{t("clipper.saveSnapshotToggle")}</span>
            </label>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={appendToDaily}
              onCheckedChange={(checked) => onChangeAppendToDaily(Boolean(checked))}
            />
            <span>{t("clipper.appendDailyToggle")}</span>
          </label>
        </div>
      </GridDisclosure>
    </>
  );
}
