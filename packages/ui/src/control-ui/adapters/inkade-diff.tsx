"use client";

import {
  CodeDiff as CuCodeDiff,
  type CodeDiffProps as CuCodeDiffProps,
} from "@ctrl-ui/react/ui/code-diff";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";

export type { CodeDiffAnnotation, DiffLineRange, DiffSide } from "@ctrl-ui/react/ui/code-diff";
export type CodeDiffProps<T = unknown> = CuCodeDiffProps<T>;

/** Control UI code diff with Inkade's localized label set. */
export function CodeDiff<T = unknown>(props: CodeDiffProps<T>): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <CuCodeDiff<T>
      {...props}
      copiedLabel={props.copiedLabel ?? t("controlUi.codeDiff.copiedLabel")}
      copyFailedLabel={props.copyFailedLabel ?? t("controlUi.codeDiff.copyFailedLabel")}
      copyLabel={props.copyLabel ?? t("controlUi.codeDiff.copyLabel")}
      emptyLabel={props.emptyLabel ?? t("controlUi.codeDiff.emptyLabel")}
      expandLabel={props.expandLabel ?? t("controlUi.codeDiff.expandLabel")}
      getFileCountLabel={
        props.getFileCountLabel ??
        ((count) => t("controlUi.codeDiff.fileCountLabel", { count }))
      }
      getHiddenLinesLabel={
        props.getHiddenLinesLabel ??
        ((count) => t("controlUi.codeDiff.hiddenLinesLabel", { count }))
      }
      getLineLabel={props.getLineLabel ?? ((role, line) => t("controlUi.codeDiff.lineLabel", { line: line ?? 0, role }))}
      getStatsLabel={
        props.getStatsLabel ??
        ((additions, deletions) => t("controlUi.codeDiff.statsLabel", { additions, deletions }))
      }
      noNewlineLabel={props.noNewlineLabel ?? t("controlUi.codeDiff.noNewlineLabel")}
      showAllLabel={props.showAllLabel ?? t("controlUi.codeDiff.showAllLabel")}
      showFewerLabel={props.showFewerLabel ?? t("controlUi.codeDiff.showFewerLabel")}
    />
  );
}
