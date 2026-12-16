import { t } from "@inkade/i18n";
import type React from "react";
import { toastManager } from "../control-ui/adapters/inkade-toast.tsx";

export interface ToastManagerLike {
  add: typeof toastManager.add;
  close: typeof toastManager.close;
}

export interface UndoToastActionOptions {
  readonly title: string;
  readonly description?:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined;
  readonly onUndo: () => Promise<void> | void;
  readonly undoLabel?: string | undefined;
  readonly undoErrorTitle?: string | undefined;
  readonly timeout?: number | undefined;
}

export interface ActionToastOptions {
  readonly title: string;
  readonly description?:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined;
  readonly actionLabel: string;
  readonly onAction: () => void;
  readonly type?: "info" | "success" | "warning" | undefined;
  readonly timeout?: number | undefined;
}

export interface InkadeNotifier {
  success(title: string, description?: string): void;
  info(title: string, description?: string): void;
  warning(title: string, description?: string): void;
  error(title: string, error?: unknown): void;
  withAction(options: ActionToastOptions): void;
  withUndo(options: UndoToastActionOptions): void;
}

function formatErrorDescription(error: unknown): string | undefined {
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function resolveDescription(
  description:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined,
  close: () => void,
): React.ReactNode | undefined {
  return typeof description === "function" ? description({ close }) : description;
}

/**
 * Creates a unified toast notifier bound to the given Control UI toast manager.
 * Guarantees consistent durations, error `title + description` structure, and
 * close-on-click behavior for action/undo buttons.
 */
export function createInkadeNotifier(manager: ToastManagerLike = toastManager): InkadeNotifier {
  const showError = (title: string, error?: unknown): void => {
    const description = formatErrorDescription(error);
    manager.add({
      title,
      ...(description ? { description } : {}),
      type: "error",
      timeout: 5000,
    });
  };

  return {
    success: (title, description) => {
      manager.add({
        title,
        ...(description ? { description } : {}),
        type: "success",
        timeout: 3000,
      });
    },
    info: (title, description) => {
      manager.add({
        title,
        ...(description ? { description } : {}),
        type: "info",
        timeout: 4000,
      });
    },
    warning: (title, description) => {
      manager.add({
        title,
        ...(description ? { description } : {}),
        type: "warning",
        timeout: 6000,
      });
    },
    error: showError,
    withAction: (options) => {
      const { title, description, actionLabel, onAction, type = "success", timeout = 6000 } = options;
      let toastId = "";
      const close = () => {
        if (toastId) manager.close(toastId);
      };
      const resolvedDescription = resolveDescription(description, close);
      toastId = manager.add({
        title,
        ...(resolvedDescription !== undefined ? { description: resolvedDescription } : {}),
        type,
        timeout,
        actionProps: {
          children: actionLabel,
          onClick: () => {
            close();
            onAction();
          },
        },
      });
    },
    withUndo: (options) => {
      const { title, description, onUndo, undoLabel, undoErrorTitle, timeout = 5000 } = options;
      let toastId = "";
      const close = () => {
        if (toastId) manager.close(toastId);
      };
      const resolvedDescription = resolveDescription(description, close);
      toastId = manager.add({
        title,
        ...(resolvedDescription !== undefined ? { description: resolvedDescription } : {}),
        type: "info",
        timeout,
        actionProps: {
          children: undoLabel ?? t("common.undo"),
          onClick: () => {
            close();
            void Promise.resolve(onUndo()).catch((err: unknown) => {
              showError(
                undoErrorTitle ?? t("common.undoFailed"),
                formatErrorDescription(err) ?? t("common.pleaseRetry"),
              );
            });
          },
        },
      });
    },
  };
}

export const inkadeNotifier: InkadeNotifier = createInkadeNotifier(toastManager);
