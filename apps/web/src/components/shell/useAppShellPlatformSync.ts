import { asWorkspaceId, ignoreExpectedError } from "@inkade/core";
import {
  detectTauriRuntime,
  parseInkadeDeepLink,
  syncTrayWaitingInputCount,
} from "@inkade/desktop/bridge";
import { invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { resolveNewDocWorkspaceScope } from "../../features/shell/new-doc-draft.ts";
import { drainPendingNewDocCrashSnapshotsToOutbox } from "../../features/shell/new-doc-offline-queue.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { navigateWorkspacePath } from "./route-meta-resolver.ts";

type TauriRuntime = NonNullable<ReturnType<typeof detectTauriRuntime>>;

/**
 * Resolves a queued cold-start deep link to a router path. The Rust shell queues both
 * `inkade://` URLs and validated internal route paths, so both shapes are accepted.
 */
function resolveDeepLinkNavigationTarget(raw: string): string | null {
  const parsed = parseInkadeDeepLink(raw);
  if (parsed) return parsed.webPath;
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return null;
}

/**
 * Drains the shell's cold-start deep-link queue once the event listeners are live. The queue is
 * consumed on the Rust side, so a reload never replays a stale navigation.
 */
async function drainPendingColdStartDeepLinks(params: {
  readonly runtime: TauriRuntime;
  readonly router: AnyRouter;
  readonly isDisposed: () => boolean;
}): Promise<void> {
  const { router, runtime, isDisposed } = params;
  let pending: unknown;
  try {
    pending = await runtime.invoke<unknown>("take_pending_deep_links");
  } catch {
    // intentional-fallback: shells built before the cold-start queue existed only use live events
    return;
  }
  if (!Array.isArray(pending)) return;
  for (const raw of pending) {
    if (typeof raw !== "string" || isDisposed()) continue;
    const target = resolveDeepLinkNavigationTarget(raw);
    if (target) navigateWorkspacePath(router, target);
  }
}

export function useAppShellPlatformSync(params: {
  readonly embedConfig: EmbedConfig;
  readonly router: AnyRouter;
  readonly tauriRuntime: ReturnType<typeof detectTauriRuntime>;
  readonly waitingCount: number;
}): void {
  const { embedConfig, router, tauriRuntime, waitingCount } = params;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (embedConfig.embed || typeof window === "undefined") return;
    let cancelled = false;
    const prewarm = (): void => {
      if (cancelled) return;
      void import("../../features/docs/DocumentDetailView.tsx").catch((err: unknown) => {
        ignoreExpectedError(err, "optimistic_secondary");
      });
      void import("@inkade/editor/composer").catch((err: unknown) => {
        ignoreExpectedError(err, "optimistic_secondary");
      });
      void import("@inkade/editor/article").catch((err: unknown) => {
        ignoreExpectedError(err, "optimistic_secondary");
      });
    };
    const win = window as Window & {
      readonly requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
      readonly cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function" && typeof win.cancelIdleCallback === "function") {
      const idleId = win.requestIdleCallback(prewarm, { timeout: 1500 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(prewarm, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [embedConfig.embed]);

  useEffect(() => {
    const engine = syncCtx?.engine;
    if (embedConfig.embed || embedConfig.readonly || !engine || typeof window === "undefined") return;
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    const token =
      typeof client.getConnectionConfig === "function"
        ? client.getConnectionConfig().token
        : undefined;
    const runDrain = (): void => {
      const rawWsId = client.getConnectionConfig().workspaceId;
      void drainPendingNewDocCrashSnapshotsToOutbox(scope, engine, token, {
        workspaceId: rawWsId ? asWorkspaceId(rawWsId) : undefined,
      })
        .then((drained) => {
          if (drained > 0) {
            void invalidateQueryKeys(queryClient, [
              inkadeQueryKeys.documentsPrefix(),
              inkadeQueryKeys.workspaceSummary(),
            ]);
          }
        })
        .catch((err: unknown) => {
          ignoreExpectedError(err, "optimistic_secondary");
        });
    };
    runDrain();
    window.addEventListener("online", runDrain);
    return () => {
      window.removeEventListener("online", runDrain);
    };
  }, [client, embedConfig.embed, embedConfig.readonly, queryClient, syncCtx?.engine]);

  useEffect(() => {
    if (!tauriRuntime) return;
    void syncTrayWaitingInputCount(waitingCount, tauriRuntime);
  }, [tauriRuntime, waitingCount]);

  useEffect(() => {
    if (!tauriRuntime?.listen) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const registrations: Array<Promise<void>> = [];
    const register = (maybePromise: Promise<() => void> | (() => void)) => {
      registrations.push(
        Promise.resolve(maybePromise)
          .then((unlisten) => {
            if (disposed) unlisten();
            else unlisteners.push(unlisten);
          })
          .catch((err: unknown) => {
            ignoreExpectedError(err, "unsupported_platform");
          }),
      );
    };

    register(
      tauriRuntime.listen("inkade://navigate", (payload) => {
        if (typeof payload !== "string") return;
        const target = payload.trim();
        if (!target.startsWith("/") || target.startsWith("//")) return;
        navigateWorkspacePath(router, target);
      }),
    );

    register(
      tauriRuntime.listen("inkade://deep-link", (payload) => {
        if (typeof payload !== "string") return;
        const parsed = parseInkadeDeepLink(payload);
        if (!parsed) return;
        navigateWorkspacePath(router, parsed.webPath);
      }),
    );

    // Cold-start links land before the listeners exist; drain them only after registration.
    void Promise.all(registrations)
      .then(() =>
        drainPendingColdStartDeepLinks({ runtime: tauriRuntime, router, isDisposed: () => disposed }),
      )
      .catch((err: unknown) => {
        ignoreExpectedError(err, "unsupported_platform");
      });

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [router, tauriRuntime]);
}
