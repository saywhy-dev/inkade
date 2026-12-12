import { useInkadeTranslation } from "@inkade/i18n";
import { useEffect, useState } from "react";
import type React from "react";
import {
  sessionExitCancel,
  sessionExitConfirmDiscard,
  sessionExitExportBackup,
  sessionExitSyncAndExit,
  useSessionExitGuardState,
} from "./session-exit-store.ts";
import { SessionExitGuardDialog } from "./SessionExitGuardDialog.tsx";

/**
 * Mounted once in the shell dialog registry so the same guard survives sidebar/drawer unmounts and
 * covers both the sidebar and settings sign-out entries.
 */
export function SessionExitGuardHost(): React.ReactElement {
  const state = useSessionExitGuardState();
  const { t } = useInkadeTranslation();
  const [discardConfirmed, setDiscardConfirmed] = useState(false);

  useEffect(() => {
    if (state.phase === "idle") setDiscardConfirmed(false);
  }, [state.phase]);

  return (
    <SessionExitGuardDialog
      backupVerified={state.phase === "exported"}
      discardConfirmed={discardConfirmed}
      errorMessage={state.errorKey ? t(state.errorKey) : undefined}
      onCancel={sessionExitCancel}
      onConfirmDiscard={sessionExitConfirmDiscard}
      onDiscardConfirmedChange={setDiscardConfirmed}
      onExportBackup={sessionExitExportBackup}
      onOpenChange={(open) => {
        if (!open) sessionExitCancel();
      }}
      onSyncAndExit={sessionExitSyncAndExit}
      open={state.phase !== "idle"}
      phase={state.phase}
      report={state.report}
    />
  );
}
