import { useInkadeTranslation } from "@inkade/i18n";
import {
  ArrowLeftDownIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  RotateCcwIcon,
} from "@inkade/ui/icons";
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
  onPrevSibling,
  onNextSibling,
  onConfirm,
  onRepick,
  onCancel,
}: {
  readonly box: RegionHighlightBox | null;
  readonly locked: boolean;
  readonly hasSelection: boolean;
  readonly onExpandParent: () => void;
  readonly onShrinkChild: () => void;
  readonly onPrevSibling: () => void;
  readonly onNextSibling: () => void;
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
      {locked ? <span className="ink-locked-pill">{t("clipper.regionLockedBadge")}</span> : null}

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
          aria-label={t("clipper.regionPrevSiblingBtn")}
          className="ink-btn-sm"
          disabled={!box}
          onClick={onPrevSibling}
          title={t("clipper.regionPrevSiblingBtn")}
          type="button"
        >
          <ChevronLeftIcon size={12} />
        </button>
        <button
          aria-label={t("clipper.regionNextSiblingBtn")}
          className="ink-btn-sm"
          disabled={!box}
          onClick={onNextSibling}
          title={t("clipper.regionNextSiblingBtn")}
          type="button"
        >
          <ChevronRightIcon size={12} />
        </button>
        <button
          className="ink-btn-sm"
          disabled={!box}
          onClick={onExpandParent}
          title={t("clipper.regionExpandParentBtn")}
          type="button"
        >
          <ArrowUpRightIcon size={12} />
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
              <RotateCcwIcon size={12} />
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
