"use client";

import {
  Toaster as CuToaster,
  toastManager,
  type ToasterProps as CuToasterProps,
} from "@ctrl-ui/react/ui/toast";
import type React from "react";
import { useControlUiLabels } from "../labels.ts";

export { toastManager };

export type ToastPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export type ToastProviderProps = Omit<CuToasterProps, "label" | "closeLabel"> & {
  children: React.ReactNode;
  /** Accepted for Inkade API compatibility; Control UI pins the toaster position. */
  position?: ToastPosition | undefined;
  portalProps?: unknown;
};

/** Single Control UI toast engine for the whole app. */
export function ToastProvider({
  children,
  position: _position,
  portalProps: _portalProps,
  ...props
}: ToastProviderProps): React.ReactElement {
  const labels = useControlUiLabels();
  return (
    <>
      {children}
      <CuToaster
        {...props}
        closeLabel={labels.dismissNotification}
        errorLabel={labels.notificationError}
        infoLabel={labels.notificationInfo}
        label={labels.notifications}
        loadingLabel={labels.loading}
        successLabel={labels.notificationSuccess}
        warningLabel={labels.notificationWarning}
      />
    </>
  );
}
