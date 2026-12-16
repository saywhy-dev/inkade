import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Checkbox } from "@inkade/ui/primitives";
import type { ReactElement } from "react";
import { CLIP_MODES } from "../../shared/clipper-catalog.ts";
import type { ClipExtractionMode } from "../../shared/storage/types.ts";
import { TypedSelectField } from "../shared/TypedSelectField.tsx";

export interface PopupAdvancedOptionsProps {
  readonly advancedSummary: string;
  readonly extractorName: string;
  readonly draftRestored: boolean;
  readonly clipMode: ClipExtractionMode;
  readonly mirrorImages: boolean;
  readonly saveSnapshot: boolean;
  readonly appendToDaily: boolean;
  readonly onChangeClipMode: (mode: ClipExtractionMode) => void;
  readonly onChangeMirrorImages: (checked: boolean) => void;
  readonly onChangeSaveSnapshot: (checked: boolean) => void;
  readonly onChangeAppendToDaily: (checked: boolean) => void;
}

/**
 * Advanced extraction controls rendered inside the details disclosure — never as a second
 * nested toggle, so one tap reveals every capability the popup owns.
 */
export function PopupAdvancedOptions({
  advancedSummary,
  extractorName,
  draftRestored,
  clipMode,
  mirrorImages,
  saveSnapshot,
  appendToDaily,
  onChangeClipMode,
  onChangeMirrorImages,
  onChangeSaveSnapshot,
  onChangeAppendToDaily,
}: PopupAdvancedOptionsProps): ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/25 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] text-muted-foreground">
          {t("clipper.extractorBadge", { name: extractorName })}
        </span>
        {draftRestored ? (
          <Badge size="sm" variant="secondary">
            {t("clipper.draftRestoredBadge")}
          </Badge>
        ) : null}
      </div>
      <span className="text-[10.5px] leading-snug text-muted-foreground">{advancedSummary}</span>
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
  );
}
