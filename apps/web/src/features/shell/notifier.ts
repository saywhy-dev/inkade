import { t } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";

export interface InkadeNotifier {
  success(title: string, description?: string): void;
  error(title: string, error?: unknown): void;
  withUndo(options: {
    readonly title: string;
    readonly description?: string | undefined;
    readonly onUndo: () => Promise<void> | void;
  }): void;
}

export const inkadeNotifier: InkadeNotifier = {
  success: (title, description) => {
    toastManager.add({
      title,
      ...(description ? { description } : {}),
      type: "success",
      timeout: 3000,
    });
  },
  error: (title, error) => {
    toastManager.add({
      title,
      description:
        error instanceof Error ? error.message : typeof error === "string" ? error : undefined,
      type: "error",
      timeout: 5000,
    });
  },
  withUndo: ({ title, description, onUndo }) => {
    let toastId = "";
    toastId = toastManager.add({
      title,
      ...(description ? { description } : {}),
      type: "info",
      timeout: 5000,
      actionProps: {
        children: t("common.undo"),
        onClick: () => {
          if (toastId) {
            toastManager.close(toastId);
          }
          void Promise.resolve(onUndo()).catch((err: unknown) => {
            toastManager.add({
              title: t("common.undoFailed"),
              description: err instanceof Error ? err.message : t("common.pleaseRetry"),
              type: "error",
              timeout: 4000,
            });
          });
        },
      },
    });
  },
};
