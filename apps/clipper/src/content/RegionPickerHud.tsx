import { useInkadeTranslation } from "@inkade/i18n/clipper";
import {
  ArrowLeftDownIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  RotateCcwIcon,
} from "./page-ui-icons.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import type { RegionNavCapabilities } from "./region-selector-core.ts";

export interface RegionHighlightBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly tagName: string;
  readonly charCount: number;
  readonly imageCount: number;
}

export const REGION_ROLE_KEYS = {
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

/** Renders the human-readable region summary (role, word count, optional image count). */
function RegionSummaryMeta({ box }: { readonly box: RegionHighlightBox | null }) {
  const { t } = useInkadeTranslation();
  const summaryText = box
    ? `${t(REGION_ROLE_KEYS[box.tagName as keyof typeof REGION_ROLE_KEYS] ?? "clipper.regionTagBlock")} · ${t("clipper.regionPickerWords", { count: box.charCount })}${box.imageCount > 0 ? ` · ${t("clipper.imageCountMeta", { count: box.imageCount })}` : ""}`
    : t("clipper.regionPickerHint");
  return <span className="ink-region-hud-meta">{summaryText}</span>;
}

/** Locked-state controls: locked badge, summary, sibling/parent navigation and confirm actions. */
function LockedRegionContent({
  box,
  hasSelection,
  navCaps,
  onExpandParent,
  onShrinkChild,
  onPrevSibling,
  onNextSibling,
  onConfirm,
  onRepick,
}: {
  readonly box: RegionHighlightBox | null;
  readonly hasSelection: boolean;
  readonly navCaps: RegionNavCapabilities;
  readonly onExpandParent: () => void;
  readonly onShrinkChild: () => void;
  readonly onPrevSibling: () => void;
  readonly onNextSibling: () => void;
  readonly onConfirm: () => void;
  readonly onRepick: () => void;
}) {
  const { t } = useInkadeTranslation();

  return (
    <>
      <span className="ink-locked-pill">
        <span className="ink-region-tag-dot" />
        <span>{t("clipper.regionLockedBadge")}</span>
      </span>
      <RegionSummaryMeta box={box} />
      <span className="ink-sep" />
      <div className="ink-region-nav-group">
        <button
          aria-label={t("clipper.regionPrevSiblingBtn")}
          className="ink-icon-btn"
          disabled={!navCaps.canPrevSibling}
          onClick={onPrevSibling}
          title={t("clipper.regionPrevSiblingBtn")}
          type="button"
        >
          <ChevronLeftIcon size={13} />
        </button>
        <button
          aria-label={t("clipper.regionNextSiblingBtn")}
          className="ink-icon-btn"
          disabled={!navCaps.canNextSibling}
          onClick={onNextSibling}
          title={t("clipper.regionNextSiblingBtn")}
          type="button"
        >
          <ChevronRightIcon size={13} />
        </button>
      </div>
      <div className="ink-region-nav-group">
        <button
          className="ink-btn-sm"
          disabled={!navCaps.canExpandParent}
          onClick={onExpandParent}
          title={t("clipper.regionExpandParentBtn")}
          type="button"
        >
          <ArrowUpRightIcon size={12} />
          <span>{t("clipper.regionExpandParentBtn")}</span>
        </button>
        <button
          className="ink-btn-sm"
          disabled={!navCaps.canShrinkChild}
          onClick={onShrinkChild}
          title={t("clipper.regionShrinkChildBtn")}
          type="button"
        >
          <ArrowLeftDownIcon size={12} />
          <span>{t("clipper.regionShrinkChildBtn")}</span>
        </button>
      </div>
      {hasSelection ? (
        <>
          <span className="ink-sep" />
          <button
            className="ink-btn-sm"
            onClick={onRepick}
            title={t("clipper.regionRepickBtn")}
            type="button"
          >
            <RotateCcwIcon size={12} />
            <span>{t("clipper.regionRepickBtn")}</span>
          </button>
          <button className="ink-btn-sm primary" onClick={onConfirm} type="button">
            <CheckIcon size={12} />
            <span>{t("clipper.regionConfirmClipBtn")}</span>
            <kbd className="ink-kbd">{t("clipper.regionLockEnterHint")}</kbd>
          </button>
        </>
      ) : null}
    </>
  );
}

/** Hover-state content: the region summary plus the keyboard hint. */
function HoverRegionContent({ box }: { readonly box: RegionHighlightBox | null }) {
  const { t } = useInkadeTranslation();
  return (
    <>
      <RegionSummaryMeta box={box} />
      <span className="ink-sep" />
      <span className="ink-region-hud-hint">{t("clipper.regionHoverKeysHint")}</span>
    </>
  );
}

export function RegionPickerHud({
  box,
  locked,
  dockTop = false,
  hasSelection,
  navCaps,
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
  readonly dockTop?: boolean | undefined;
  readonly hasSelection: boolean;
  readonly navCaps: RegionNavCapabilities;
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
      className={`ink-region-hud ${dockTop ? "dock-top" : ""}`}
      {...INKADE_UI_CHROME_PROPS}
      onClick={(e) => e.stopPropagation()}
    >
      {locked ? (
        <LockedRegionContent
          box={box}
          hasSelection={hasSelection}
          navCaps={navCaps}
          onConfirm={onConfirm}
          onExpandParent={onExpandParent}
          onNextSibling={onNextSibling}
          onPrevSibling={onPrevSibling}
          onRepick={onRepick}
          onShrinkChild={onShrinkChild}
        />
      ) : (
        <HoverRegionContent box={box} />
      )}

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
  );
}
