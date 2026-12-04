"use client";

import {
  Toaster as CuToaster,
  toastManager,
  type ToasterProps as CuToasterProps,
} from "@ctrl-ui/react/ui/toast";
import type React from "react";
import { useControlUiLabels } from "../labels.ts";

export { toastManager };

export type ToastProviderProps = Omit<CuToasterProps, "label" | "closeLabel"> & {
  children: React.ReactNode;
  portalProps?: unknown;
};

/** Single Control UI toast engine for the whole app. Toasts are pinned bottom-end by Control UI. */
export function ToastProvider({
  children,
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
