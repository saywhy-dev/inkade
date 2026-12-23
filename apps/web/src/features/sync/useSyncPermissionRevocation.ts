import { invalidateSessionCaches } from "../../lib/query-invalidation.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import type { DeadLetterRecord, SyncDiagnosticEntry } from "@inkade/sync-engine";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { SYNC_PUSH_ERROR_CODES, TOKEN_PERMISSIONS } from "@inkade/core";

export interface UseSyncPermissionRevocationSignalParams {
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly diagnostics?: readonly SyncDiagnosticEntry[] | undefined;
  readonly queryClient: QueryClient;
}

type WhoamiPermission = WhoAmIScopeResponse["scope"]["permission"];

function forbiddenDeadLetterSignature(deadLetters: readonly DeadLetterRecord[]): string {
  return deadLetters
    .filter((entry) => entry.errorCode === SYNC_PUSH_ERROR_CODES.byKey.Forbidden)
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

function isWhoamiQueryKey(queryKey: QueryKey): boolean {
  const whoamiKey = inkadeQueryKeys.whoami();
  return queryKey.length === whoamiKey.length && queryKey.every((part, index) => part === whoamiKey[index]);
}

/**
 * A scope-change CVR diagnostic only means permissions *might* have changed: refresh `whoami`
 * silently and warn only when a write was actually rejected or the refreshed scope is a genuine
 * write → read downgrade. A normal Mode C info diagnostic with a still-writable scope is silent.
 */
export function useSyncPermissionRevocationSignal(
  params: UseSyncPermissionRevocationSignalParams,
): void {
  const { deadLetters, diagnostics, queryClient } = params;
  const { t } = useInkadeTranslation();
  const notifiedSignatureRef = useRef<string | null>(null);
  const lastPermissionRef = useRef<WhoamiPermission | null>(
    queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami())?.scope.permission ?? null,
  );
  const pendingScopeChangeRef = useRef(false);

  const notifyRevocation = useCallback(() => {
    inkadeNotifier.warning(
      t("sync.writePermissionRevokedTitle"),
      t("sync.writePermissionRevokedDesc"),
    );
  }, [t]);

  const { forbidden, signature } = useMemo(() => {
    const rejected = forbiddenDeadLetterSignature(deadLetters);
    const scopeChange = scopeChangeDiagnosticSignature(diagnostics ?? []);
    return {
      forbidden: rejected,
      signature: [rejected, scopeChange].filter(Boolean).join("::"),
    };
  }, [deadLetters, diagnostics]);

  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || !isWhoamiQueryKey(event.query.queryKey as QueryKey)) return;
      const updated = (event.query.state.data as WhoAmIScopeResponse | undefined)?.scope.permission;
      if (updated === undefined) return;
      const previous = lastPermissionRef.current;
      lastPermissionRef.current = updated;
      if (!pendingScopeChangeRef.current || previous !== TOKEN_PERMISSIONS.byKey.Write || updated !== TOKEN_PERMISSIONS.byKey.Read) return;
      pendingScopeChangeRef.current = false;
      notifyRevocation();
    });
    return unsubscribe;
  }, [notifyRevocation, queryClient]);

  useEffect(() => {
    if (!signature) {
      notifiedSignatureRef.current = null;
      pendingScopeChangeRef.current = false;
      return;
    }
    if (notifiedSignatureRef.current === signature) return;
    notifiedSignatureRef.current = signature;
    pendingScopeChangeRef.current = forbidden.length === 0;
    if (forbidden.length > 0) notifyRevocation();
    void invalidateSessionCaches(queryClient, { whoami: true });
  }, [forbidden, notifyRevocation, queryClient, signature]);
}
