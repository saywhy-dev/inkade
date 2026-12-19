/**
 * Intrinsic geometry and placeholder dimensions shared by async editor and reader blocks
 * so deferred hydration, loading states, and fallback cards preserve stable layout height.
 */
export const VIEWPORT_DEFERRED_DEFAULT_ROOT_MARGIN = "600px 0px";
export const MERMAID_DEFERRED_ROOT_MARGIN = "500px 0px";

export const INKADE_VIEW_STAGE_MAX_HEIGHT_CLASS = "max-h-[24rem]";
const INKADE_VIEW_SKELETON_TALL_HEIGHT_CLASS = "h-[24rem]";
const INKADE_VIEW_SKELETON_SHORT_HEIGHT_CLASS = "h-[12rem]";
const INKADE_VIEW_SKELETON_LIMIT_THRESHOLD = 10;

export function resolveInkadeViewSkeletonGeometry(limit?: number | null): {
  readonly heightClass: string;
  readonly rowCount: number;
} {
  const effectiveLimit = typeof limit === "number" && Number.isFinite(limit) ? limit : 24;
  if (effectiveLimit >= INKADE_VIEW_SKELETON_LIMIT_THRESHOLD) {
    return {
      heightClass: INKADE_VIEW_SKELETON_TALL_HEIGHT_CLASS,
      rowCount: 8,
    };
  }
  return {
    heightClass: INKADE_VIEW_SKELETON_SHORT_HEIGHT_CLASS,
    rowCount: Math.max(2, Math.min(4, Math.floor(effectiveLimit))),
  };
}

export const ARTIFACT_BLOCK_OUTER_MARGIN_CLASS = "my-4";

export function resolveArtifactPlaceholderStyle(heightPx: number): { readonly height: string } {
  return { height: `${heightPx}px` };
}

export const MERMAID_BLOCK_OUTER_MARGIN_CLASS = "my-5";
export const MERMAID_BLOCK_MIN_HEIGHT_CLASS = "min-h-[12rem]";

export const TASK_BLOCK_OUTER_MARGIN_CLASS = "my-2";
export const TASK_BLOCK_CARD_MIN_HEIGHT_CLASS = "min-h-[2.75rem]";
export const TASK_BLOCK_COMPACT_MIN_HEIGHT_CLASS = "min-h-[2.125rem]";

export const IMAGE_PLACEHOLDER_MIN_HEIGHT_CLASS = "min-h-32";
export const READER_FAVICON_SIZE_PX = 16;
