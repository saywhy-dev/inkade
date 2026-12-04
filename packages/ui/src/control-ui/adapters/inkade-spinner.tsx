"use client";

import {
  Spinner as ControlSpinner,
  type SpinnerProps as ControlSpinnerProps,
} from "@ctrl-ui/react/ui/spinner";
import type React from "react";
import { useControlUiLabels } from "../labels.ts";

export type SpinnerProps = ControlSpinnerProps;

/** Injects Inkade's localized label over Control UI's hardcoded "Loading". */
export function Spinner({ label, ...props }: SpinnerProps): React.ReactElement {
  const labels = useControlUiLabels();
  return <ControlSpinner label={label ?? labels.loading} {...props} />;
}
