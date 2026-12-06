import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowLeftDownIcon } from "@solar-icons/react/linear/arrow-left-down";
import { ArrowRightUpIcon } from "@solar-icons/react/linear/arrow-right-up";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";

export interface RegionHighlightBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly tagName: string;
  readonly charCount: number;
  readonly imageCount: number;
}

const REGION_ROLE_KEYS = {
  article: "clipper.regionTagArticle",
  main: "clipper.regionTagArticle",
  section: "clipper.regionTagSection",
  p: "clipper.regionTagParagraph",
  blockquote: "clipper.regionTagParagraph",
  ul: "clipper.regionTagList",
  ol: "clipper.regionTagList",
  pre: "clipper.regionTagCode",
  table: "clipper.regionTagCode",
} as const;

export function RegionPickerHud({
  box,
  locked,
  hasSelection,
  onExpandParent,
  onShrinkChild,
  onConfirm,
  onRepick,
  onCancel,
}: {
  readonly box: RegionHighlightBox | null;
  readonly locked: boolean;
  readonly hasSelection: boolean;
  readonly onExpandParent: () => void;
  readonly onShrinkChild: () => void;
  readonly onConfirm: () => void;
  readonly onRepick: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="ink-region-hud"
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => e.stopPropagation()}
    >
      {box ? (
        <span>
          {t(REGION_ROLE_KEYS[box.tagName as keyof typeof REGION_ROLE_KEYS] ?? "clipper.regionTagBlock")}
          {" · "}
          {t("clipper.regionPickerWords", { count: box.charCount })}
          {box.imageCount > 0 ? ` · ${t("clipper.imageCountMeta", { count: box.imageCount })}` : ""}
        </span>
      ) : (
        <span>{t("clipper.regionPickerHint")}</span>
      )}

      <div className="ink-toolbar-row">
        <button
          className="ink-btn-sm"
          disabled={!box}
          onClick={onExpandParent}
          title={t("clipper.regionExpandParentBtn")}
          type="button"
        >
          <ArrowRightUpIcon size={12} />
          <span>{t("clipper.regionExpandParentBtn")}</span>
        </button>
        <button
          className="ink-btn-sm"
          disabled={!box}
          onClick={onShrinkChild}
          title={t("clipper.regionShrinkChildBtn")}
          type="button"
        >
          <ArrowLeftDownIcon size={12} />
          <span>{t("clipper.regionShrinkChildBtn")}</span>
        </button>
        {locked && hasSelection ? (
          <>
            <button className="ink-btn-sm primary" onClick={onConfirm} type="button">
              <CheckIcon size={12} />
              <span>{t("clipper.regionConfirmClipBtn")}</span>
            </button>
            <button
              className="ink-btn-sm"
              onClick={onRepick}
              title={t("clipper.regionRepickBtn")}
              type="button"
            >
              <RotateAnticlockwiseIcon size={12} />
            </button>
          </>
        ) : null}
        <button
          aria-label={t("common.cancel")}
          className="ink-icon-btn"
          onClick={onCancel}
          title={t("common.cancel")}
          type="button"
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
}
