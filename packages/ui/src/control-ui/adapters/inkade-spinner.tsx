"use client";

import {
  Spinner as ControlSpinner,
  type SpinnerProps as ControlSpinnerProps,
} from "@ctrl-ui/react/ui/spinner";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { CONTROL_UI_LABEL_KEYS } from "../labels.ts";

export type SpinnerProps = ControlSpinnerProps;

/** Injects Inkade's localized label over Control UI's hardcoded "Loading". */
export function Spinner({ label, ...props }: SpinnerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  // Only the one key this adapter needs: building all 18 Control UI labels cost ~38µs per render
  // and Spinner re-renders inside every `Button loading` state.
  return <ControlSpinner label={label ?? t(CONTROL_UI_LABEL_KEYS.loading)} {...props} />;
}
