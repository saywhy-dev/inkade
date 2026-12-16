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
import { InkButton } from "./ui/InkButton.tsx";
import { InkTag } from "./ui/InkTag.tsx";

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
      <InkTag dot variant="locked">
        <span>{t("clipper.regionLockedBadge")}</span>
      </InkTag>
      <RegionSummaryMeta box={box} />
      <span className="ink-sep" />
      <div className="ink-region-nav-group">
        <InkButton
          aria-label={t("clipper.regionPrevSiblingBtn")}
          disabled={!navCaps.canPrevSibling}
          onClick={onPrevSibling}
          title={t("clipper.regionPrevSiblingBtn")}
          variant="icon"
        >
          <ChevronLeftIcon size={13} />
        </InkButton>
        <InkButton
          aria-label={t("clipper.regionNextSiblingBtn")}
          disabled={!navCaps.canNextSibling}
          onClick={onNextSibling}
          title={t("clipper.regionNextSiblingBtn")}
          variant="icon"
        >
          <ChevronRightIcon size={13} />
        </InkButton>
      </div>
      <div className="ink-region-nav-group">
        <InkButton
          disabled={!navCaps.canExpandParent}
          onClick={onExpandParent}
          title={t("clipper.regionExpandParentBtn")}
        >
          <ArrowUpRightIcon size={12} />
          <span>{t("clipper.regionExpandParentBtn")}</span>
        </InkButton>
        <InkButton
          disabled={!navCaps.canShrinkChild}
          onClick={onShrinkChild}
          title={t("clipper.regionShrinkChildBtn")}
        >
          <ArrowLeftDownIcon size={12} />
          <span>{t("clipper.regionShrinkChildBtn")}</span>
        </InkButton>
      </div>
      {hasSelection ? (
        <>
          <span className="ink-sep" />
          <InkButton onClick={onRepick} title={t("clipper.regionRepickBtn")}>
            <RotateCcwIcon size={12} />
            <span>{t("clipper.regionRepickBtn")}</span>
          </InkButton>
          <InkButton onClick={onConfirm} variant="primary">
            <CheckIcon size={12} />
            <span>{t("clipper.regionConfirmClipBtn")}</span>
            <InkTag variant="kbd">{t("clipper.regionLockEnterHint")}</InkTag>
          </InkButton>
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

      <InkButton aria-label={t("common.cancel")} onClick={onCancel} title={t("common.cancel")} variant="icon">
        <CloseIcon size={14} />
      </InkButton>
    </div>
  );
}
