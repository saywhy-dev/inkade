"use client";

import {
  Spinner as ControlSpinner,
  type SpinnerProps as ControlSpinnerProps,
} from "@ctrl-ui/react/ui/spinner";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { cn } from "../../lib/utils.ts";
import { CONTROL_UI_LABEL_KEYS } from "../labels.ts";

export type SpinnerProps = ControlSpinnerProps;

const SPINNER_SIZE_CLASS: Readonly<Record<NonNullable<SpinnerProps["size"]>, string>> = {
  xs: "size-3",
  sm: "size-4",
  md: "size-5",
  lg: "size-6",
};

const EXPLICIT_DIMENSION_RE = /(?:^|\s)(?:[a-z-]+:)*(?:size|w|h)-\S+/;

/** Injects Inkade's localized label over Control UI's hardcoded "Loading". */
export function Spinner({ label, className, size = "sm", ...props }: SpinnerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasExplicitDimension = Boolean(className && EXPLICIT_DIMENSION_RE.test(className));
  // Only the one key this adapter needs: building all 18 Control UI labels cost ~38µs per render
  // and Spinner re-renders inside every `Button loading` state.
  return (
    <ControlSpinner
      className={cn(
        "items-center justify-center shrink-0 [&>[data-slot=indicator]]:size-full",
        !hasExplicitDimension && SPINNER_SIZE_CLASS[size],
        className,
      )}
      label={label ?? t(CONTROL_UI_LABEL_KEYS.loading)}
      size={size}
      {...props}
    />
  );
}
