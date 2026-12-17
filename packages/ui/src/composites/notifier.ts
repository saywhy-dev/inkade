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

function resolveErrorToastDescription(
  title: string,
  error?: unknown,
  fallbackDescription?: string,
): string | undefined {
  if (error === undefined || error === null) {
    return fallbackDescription;
  }
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed.length > 0 ? trimmed : fallbackDescription;
  }
  return resolveUserFacingError(error, { title, fallbackDescription }).description;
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
    const description = resolveErrorToastDescription(title, error);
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
              const undoTitle = undoErrorTitle ?? t("common.undoFailed");
              const description = resolveErrorToastDescription(
                undoTitle,
                err,
                t("common.pleaseRetry"),
              );
              showError(undoTitle, description);
            });
          },
        },
      });
    },
  };
}

export interface PresentUserFacingErrorOptions {
  /** Localized action context title (e.g. "Failed to save note"). Defaults to localized generic title. */
  readonly title?: string | undefined;
  /** Safe localized fallback description used ONLY when error cannot be mapped to a known error code/category. */
  readonly fallbackDescription?: string | undefined;
  readonly notifier?: InkadeNotifier | undefined;
  readonly manager?: ToastManagerLike | undefined;
}

export interface ResolvedUserFacingError {
  readonly code: string;
  readonly title: string;
  readonly description: string;
}

const ERROR_CODE_KEY_MAP = {
  UNAUTHORIZED: "errors.unauthorized",
  SESSION_EXPIRED: "errors.sessionExpired",
  TOKEN_REVOKED: "errors.tokenRevoked",
  FORBIDDEN: "errors.forbidden",
  NOT_FOUND: "errors.notFound",
  VALIDATION_ERROR: "errors.validationError",
  CONFLICT: "errors.conflict",
  VERSION_CONFLICT: "errors.versionConflict",
  INVALID_PARENT_CYCLE: "errors.invalidParentCycle",
  SECTION_NOT_FOUND: "errors.sectionNotFound",
  HARD_DELETE_BLOCKED: "errors.hardDeleteBlocked",
  RATE_LIMITED: "errors.rateLimited",
  PROTOCOL_VERSION_MISMATCH: "errors.protocolVersionMismatch",
  INTERNAL_ERROR: "errors.internalError",
  NETWORK_ERROR: "errors.networkError",
  TIMEOUT: "errors.timeout",
  OPFS_LOCKED: "errors.storageLocked",
  STORAGE_LOCKED: "errors.storageLocked",
  STORAGE_QUOTA_EXCEEDED: "errors.storageQuotaExceeded",
  QUOTA_EXCEEDED: "errors.storageQuotaExceeded",
  WASM_INIT_FAILED: "errors.storageInitFailed",
} as const;

const HTTP_STATUS_ERROR_CODE: Readonly<Record<number, string>> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  408: "TIMEOUT",
  409: "CONFLICT",
  412: "VERSION_CONFLICT",
  422: "VALIDATION_ERROR",
  429: "RATE_LIMITED",
  504: "TIMEOUT",
};

function isKnownErrorCode(code: string): code is keyof typeof ERROR_CODE_KEY_MAP {
  return Object.hasOwn(ERROR_CODE_KEY_MAP, code);
}

function classifyErrorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
    if (typeof record.code === "string" && isKnownErrorCode(record.code)) {
      return record.code;
    }
    if (typeof record.status === "number") {
      const mappedByStatus = HTTP_STATUS_ERROR_CODE[record.status];
      if (mappedByStatus) return mappedByStatus;
      if (record.status >= 500) return "INTERNAL_ERROR";
    }
    const name = typeof record.name === "string" ? record.name : "";
    const rawMsg = typeof record.message === "string" ? record.message : "";
    if (name === "AbortError" || name === "TimeoutError" || /timeout|timed out/i.test(rawMsg)) {
      return "TIMEOUT";
    }
    if (name === "QuotaExceededError") {
      return "STORAGE_QUOTA_EXCEEDED";
    }
    if (
      name === "NoModificationAllowedError" ||
      /opfs|access handle|locked by another tab/i.test(rawMsg)
    ) {
      return "STORAGE_LOCKED";
    }
    if (/wa-sqlite|wasm|locatefile/i.test(rawMsg)) {
      return "WASM_INIT_FAILED";
    }
    if (
      (error instanceof TypeError && /fetch|network|load/i.test(rawMsg)) ||
      /networkerror|failed to fetch|econnrefused|offline/i.test(rawMsg)
    ) {
      return "NETWORK_ERROR";
    }
  }
  return "UNKNOWN";
}

/**
 * Resolves any thrown value into localized user-facing copy by structured `code`/`status`/`name`,
 * never exposing raw `error.message`, SQL diagnostics, or stack strings to users.
 */
export function resolveUserFacingError(
  error: unknown,
  options?: Pick<PresentUserFacingErrorOptions, "title" | "fallbackDescription">,
): ResolvedUserFacingError {
  const code = classifyErrorCode(error);
  const mappedKey = isKnownErrorCode(code) ? ERROR_CODE_KEY_MAP[code] : undefined;
  const description = mappedKey
    ? String(t(mappedKey))
    : (options?.fallbackDescription ?? String(t("errors.unknown")));
  return {
    code,
    title: options?.title ?? String(t("errors.defaultTitle")),
    description,
  };
}

/**
 * Maps an error strictly via `@inkade/i18n` error keys and displays a consistent toast notification,
 * blocking raw `error.message` leakage across Web, Clipper, and Desktop surfaces.
 */
export function presentUserFacingError(
  error: unknown,
  options?: PresentUserFacingErrorOptions,
): ResolvedUserFacingError {
  const resolved = resolveUserFacingError(error, options);
  const targetNotifier =
    options?.notifier ?? (options?.manager ? createInkadeNotifier(options.manager) : inkadeNotifier);
  targetNotifier.error(resolved.title, resolved.description);
  return resolved;
}

export const inkadeNotifier: InkadeNotifier = createInkadeNotifier(toastManager);
