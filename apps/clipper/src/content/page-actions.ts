import type { useInkadeTranslation } from "@inkade/i18n/clipper";
import { submitClipWithFeedback } from "../shared/clip-submission.ts";
import { formatLocalizedClipperError } from "../shared/error-format.ts";
import { getWebExt } from "../shared/webext.ts";

/** Reply shape every background action these page helpers dispatch answers with. */
export interface PageActionResponse {
  readonly ok: boolean;
  readonly queued?: boolean | undefined;
  readonly authRequired?: boolean | undefined;
  readonly message?: string | undefined;
  readonly openUrl?: string | undefined;
  readonly error?: string | undefined;
}

export type PageTranslate = ReturnType<typeof useInkadeTranslation>["t"];

/** i18n key for the failure toast. */
export type PageErrorKey = "clipper.clipFailed" | "clipper.highlightFailed";
/** i18n key for a fixed success toast, used when the reply carries no message. */
export type PageSuccessKey = "clipper.highlightUpdated";

export interface ToastInput {
  readonly kind: "info" | "success" | "error";
  readonly text: string;
  readonly openUrl?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  /** Fired once if the toast expires or is manually closed without invoking `onAction`. */
  readonly onCommit?: (() => void) | undefined;
  readonly durationMs?: number | undefined;
}

export async function sendBgMessage<T = unknown>(payload: Record<string, unknown>): Promise<T> {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) {
    throw new Error("Extension runtime unavailable");
  }
  return ext.runtime.sendMessage<T>(payload);
}

export interface RunPageActionOptions<T extends PageActionResponse> {
  /** Background message payload. */
  readonly message: Record<string, unknown> & { readonly type: string };
  /** i18n key for the error toast when the action fails. */
  readonly errorKey: PageErrorKey;
  readonly t: PageTranslate;
  readonly pushToast: (item: ToastInput) => void;
  /** Fixed success toast key; without it the reply's own `message` is shown. */
  readonly successKey?: PageSuccessKey | undefined;
  /** Per-action side effect, run before the success toast; throwing fails the action. */
  readonly onSuccess?: ((res: T) => void) | undefined;
}

/**
 * One round trip to the background worker: send, fail loudly on `ok: false`,
 * apply the per-action side effect, then toast success or failure via the
 * shared Clipper submission orchestrator.
 */
export async function runPageAction<T extends PageActionResponse>({
  message,
  errorKey,
  t,
  pushToast,
  successKey,
  onSuccess,
}: RunPageActionOptions<T>): Promise<boolean> {
  let succeeded = false;
  await submitClipWithFeedback<T, never>({
    message,
    fallbackError: "Failed",
    onBgSuccess: (res) => {
      if (res.authRequired) {
        pushToast({
          kind: "error",
          text:
            res.message ||
            t(errorKey, {
              error: formatLocalizedClipperError(res.error || "UNAUTHORIZED", {
                isWriteOperation: true,
                t,
              }),
            }),
        });
        return;
      }
      onSuccess?.(res);
      succeeded = true;
      if (successKey) pushToast({ kind: "success", text: t(successKey) });
      else if (res.message) pushToast({ kind: "success", text: res.message, openUrl: res.openUrl });
    },
    onError: (err) => {
      pushToast({
        kind: "error",
        text: t(errorKey, {
          error: formatLocalizedClipperError(err, { isWriteOperation: true, t }),
        }),
      });
    },
  });
  return succeeded;
}
