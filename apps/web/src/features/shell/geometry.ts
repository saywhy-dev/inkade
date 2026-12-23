import {
  READER_MEASURES,
  WORKSPACE_CANVAS_WIDTHS,
  type ReaderMeasurePref,
  type WorkspaceCanvasWidth,
} from "@inkade/core";

/**
 * Single source of truth for page/column width governance across Inkade Web.
 *
 * - `split-pane`: Inbox, Library(list), Threads(status) — always full-width flush-left;
 *   must never wrap MasterListPane in `mx-auto max-w-*` or expose a fake canvas-width control.
 * - `board-or-agenda`: Library(board|table), Tasks(board|agenda), Daily(kanban) — always fluid.
 * - `single-column`: Library(grid), Tasks(list), Threads(conflicts), Trash — honors `canvasWidth`.
 * - `reader`: DocumentDetail, Daily(outline|tasks) — honors 4-stop `readerMeasure` (65ch/72ch/88ch/full).
 */
export type WidthScope =
  | { readonly kind: "split-pane" }
  | { readonly kind: "board-or-agenda" }
  | { readonly kind: "single-column"; readonly canvasWidth: WorkspaceCanvasWidth }
  | { readonly kind: "reader"; readonly measure: ReaderMeasurePref };

export function resolveReaderMeasureClass(measure: ReaderMeasurePref): string {
  switch (measure) {
    case READER_MEASURES.byKey.V65ch:
      return "mx-auto max-w-[var(--inkade-measure-narrow)]";
    case READER_MEASURES.byKey.V72ch:
      return "mx-auto max-w-[var(--inkade-measure-default)]";
    case READER_MEASURES.byKey.V88ch:
      return "mx-auto max-w-[var(--inkade-measure-wide)]";
    case READER_MEASURES.byKey.Full:
      return "max-w-none";
  }
}

export function resolveWidthContainerClass(scope: WidthScope): string {
  switch (scope.kind) {
    case "split-pane":
    case "board-or-agenda":
      return "max-w-none";
    case "single-column":
      return scope.canvasWidth === WORKSPACE_CANVAS_WIDTHS.byKey.Centered
        ? "mx-auto max-w-[960px]"
        : "max-w-none";
    case "reader":
      return resolveReaderMeasureClass(scope.measure);
  }
}
