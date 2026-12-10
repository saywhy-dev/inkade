import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import type { DeadLetterRecord, SyncDiagnosticEntry } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

export interface UseSyncPermissionRevocationSignalParams {
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly diagnostics?: readonly SyncDiagnosticEntry[] | undefined;
  readonly queryClient: QueryClient;
}

function forbiddenDeadLetterSignature(deadLetters: readonly DeadLetterRecord[]): string {
  return deadLetters
    .filter((entry) => entry.errorCode === "FORBIDDEN")
    .map((entry) => entry.mutationId)
    .sort()
    .join("|");
}

function scopeChangeDiagnosticSignature(diagnostics: readonly SyncDiagnosticEntry[]): string {
  return diagnostics
    .filter((entry) => /scope change|scope_hash|scopeHash|FORBIDDEN|\b403\b/i.test(entry.message))
    .map((entry) => entry.id)
    .sort()
    .join("|");
}

/**
 * A denied queued write (or a live scope narrowing) means the mounted view may still believe it
 * can write. Refresh `whoami` so `useReadOnlyMode()` flips immediately, and explain the rejected
 * edit once instead of leaving only a dead-letter counter in the header.
 */
export function useSyncPermissionRevocationSignal(
  params: UseSyncPermissionRevocationSignalParams,
): void {
  const { deadLetters, diagnostics, queryClient } = params;
  const { t } = useInkadeTranslation();
  const notifiedSignatureRef = useRef<string | null>(null);
  const signature = useMemo(() => {
    const forbidden = forbiddenDeadLetterSignature(deadLetters);
    const scopeChange = scopeChangeDiagnosticSignature(diagnostics ?? []);
    return [forbidden, scopeChange].filter(Boolean).join("::");
  }, [deadLetters, diagnostics]);

  useEffect(() => {
    if (!signature) {
      notifiedSignatureRef.current = null;
      return;
    }
    if (notifiedSignatureRef.current === signature) return;
    notifiedSignatureRef.current = signature;
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
    toastManager.add({
      title: t("sync.writePermissionRevokedTitle"),
      description: t("sync.writePermissionRevokedDesc"),
      type: "warning",
      timeout: 6000,
    });
  }, [queryClient, signature, t]);
}
