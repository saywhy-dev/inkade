import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import {
  useCustomHotkeys,
  useHotkeyRecorder,
  type AppHotkey,
  type AppHotkeyStatus,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import type React from "react";
import { useEffect, useState } from "react";
import type { AppHotkeyId } from "../../features/shell/app-hotkeys.ts";
import { HotkeyChordDisplay } from "../../lib/hotkey-display.tsx";
import { setHotkeyRecorderActive } from "../../lib/shortcuts.ts";

export interface ShortcutBindingRowProps {
  readonly id: AppHotkeyId;
  readonly label: string;
  readonly appHotkey: AppHotkey;
  readonly status: AppHotkeyStatus;
  readonly drawerOpen: boolean;
  readonly onBeforeRecordStart: () => void;
}

const STATUS_LABEL_KEYS: Readonly<
  Record<
    AppHotkeyStatus,
    | "nav.shortcutStatusActive"
    | "nav.shortcutStatusSuspended"
    | "nav.shortcutStatusDisabled"
    | "nav.shortcutStatusInactive"
    | "nav.shortcutStatusUnbound"
  >
> = {
  active: "nav.shortcutStatusActive",
  suspended: "nav.shortcutStatusSuspended",
  disabled: "nav.shortcutStatusDisabled",
  inactive: "nav.shortcutStatusInactive",
  unbound: "nav.shortcutStatusUnbound",
};

/**
 * Editable shortcut binding row enforcing all 5 Inkade recorder rules:
 * 1. Blurs drawer search input before `startRecording()`.
 * 2. Stores conflict errors via `onReject` state (since `HotkeyRecorderState` has no error field).
 * 3. Cancels active recording whenever `drawerOpen` transitions to `false` (for `LazyDialogGate`).
 * 4. Never silently unbinds on empty Backspace — unbind happens only via the explicit Unbind button.
 * 5. Uses `maxSteps: 3`, `idleTimeoutMs: 1200`, blur hint, and global `setHotkeyRecorderActive(true)`.
 */
export function ShortcutBindingRow({
  id,
  label,
  appHotkey,
  status,
  drawerOpen,
  onBeforeRecordStart,
}: ShortcutBindingRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { customHotkeys, findConflicts, setCustomHotkey, resetCustomHotkey } = useCustomHotkeys();
  const [rejectError, setRejectError] = useState<string | null>(null);

  const recorder = useHotkeyRecorder({
    maxSteps: 3,
    idleTimeoutMs: 1200,
    validate: (candidate: Hotkey, context) => {
      const conflicts = findConflicts(id, candidate, context);
      if (conflicts.length === 0) return true;
      const firstConflict = conflicts[0];
      const conflictLabelKey = firstConflict?.meta?.settingsLabelKey ?? firstConflict?.meta?.labelKey;
      const conflictName = conflictLabelKey ? t(conflictLabelKey) : (firstConflict?.id ?? "");
      return t("nav.shortcutConflict", { name: conflictName });
    },
    onRecord: (candidate: Hotkey, context) => {
      setRejectError(null);
      const conflicts = setCustomHotkey(id, candidate, context);
      if (conflicts.length > 0) {
        const firstConflict = conflicts[0];
        const conflictLabelKey = firstConflict?.meta?.settingsLabelKey ?? firstConflict?.meta?.labelKey;
        const conflictName = conflictLabelKey ? t(conflictLabelKey) : (firstConflict?.id ?? "");
        setRejectError(t("nav.shortcutConflict", { name: conflictName }));
      }
    },
    onReject: (rejection) => {
      setRejectError(rejection.message ?? t("nav.shortcutConflict", { name: "" }));
    },
  });

  const isRecording = recorder.isRecording;
  const cancelRecording = recorder.cancelRecording;
  const startRecording = recorder.startRecording;

  useEffect(() => {
    if (!isRecording) return undefined;
    return setHotkeyRecorderActive(true);
  }, [isRecording]);

  useEffect(() => {
    if (!drawerOpen && isRecording) {
      cancelRecording();
      setRejectError(null);
    }
  }, [cancelRecording, drawerOpen, isRecording]);

  const isCustomized = Object.prototype.hasOwnProperty.call(customHotkeys, id);
  const showMutedStatus =
    status === "suspended" || status === "disabled" || status === "unbound";

  const handleStartClick = (): void => {
    setRejectError(null);
    onBeforeRecordStart();
    startRecording();
  };

  return (
    <div
      className="flex flex-col gap-0.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-muted/50"
      data-hotkey-id={id}
      data-hotkey-status={status}
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-foreground/90">{label}</span>
        {showMutedStatus ? (
          <Badge className="shrink-0 text-[10px]" size="sm" variant="secondary">
            {t(STATUS_LABEL_KEYS[status])}
          </Badge>
        ) : null}
        <div className="flex shrink-0 items-center gap-1">
          {isRecording ? (
            <Button
              data-testid={`shortcut-cancel-${id}`}
              onClick={() => {
                cancelRecording();
                setRejectError(null);
              }}
              size="xs"
              type="button"
              variant="secondary"
            >
              {t("nav.shortcutRecordCancel")}
            </Button>
          ) : (
            <button
              aria-label={`${t("nav.shortcutRecordStart")}: ${label}`}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`shortcut-rebind-${id}`}
              onClick={handleStartClick}
              title={t("nav.shortcutRecordStart")}
              type="button"
            >
              {appHotkey.hotkey ? (
                <HotkeyChordDisplay className="shrink-0 gap-0.5" hotkey={appHotkey.hotkey} size="sm" />
              ) : (
                <span className="text-[11px] text-muted-foreground">{t("nav.shortcutStatusUnbound")}</span>
              )}
            </button>
          )}
          {!isRecording && appHotkey.hotkey ? (
            <Button
              aria-label={`${t("nav.shortcutUnbind")}: ${label}`}
              data-testid={`shortcut-unbind-${id}`}
              onClick={() => {
                setRejectError(null);
                setCustomHotkey(id, null);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("nav.shortcutUnbind")}
            </Button>
          ) : null}
          {!isRecording && isCustomized ? (
            <Button
              aria-label={`${t("nav.shortcutResetOne")}: ${label}`}
              data-testid={`shortcut-reset-${id}`}
              onClick={() => {
                setRejectError(null);
                resetCustomHotkey(id);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("nav.shortcutResetOne")}
            </Button>
          ) : null}
        </div>
      </div>
      {isRecording ? (
        <p className="text-[11px] text-muted-foreground" data-testid={`shortcut-recording-hint-${id}`}>
          {t("nav.shortcutRecordRecording")} · {t("nav.shortcutRecordBlurHint")}
        </p>
      ) : null}
      {rejectError ? (
        <p className="text-[11px] text-destructive-text" data-testid={`shortcut-error-${id}`} role="alert">
          {rejectError}
        </p>
      ) : null}
    </div>
  );
}
