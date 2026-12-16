import {
  detectTauriRuntime,
  parseInkadeDeepLink,
  syncTrayWaitingInputCount,
} from "@inkade/desktop/bridge";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { resolveNewDocWorkspaceScope } from "../../features/shell/new-doc-draft.ts";
import { flushPendingNewDocOfflineQueue } from "../../features/shell/new-doc-offline-queue.ts";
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
  const queryClient = useQueryClient();

  useEffect(() => {
    if (embedConfig.embed || typeof window === "undefined") return;
    let cancelled = false;
    const prewarm = (): void => {
      if (cancelled) return;
      void import("../../features/docs/DocumentDetailView.tsx").catch(() => undefined);
      void import("@inkade/editor/composer").catch(() => undefined);
      void import("@inkade/editor/article").catch(() => undefined);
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
    if (embedConfig.embed || embedConfig.readonly || typeof window === "undefined") return;
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    const runFlush = (): void => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      void flushPendingNewDocOfflineQueue(scope, client)
        .then((applied) => {
          if (applied > 0) {
            void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
          }
        })
        .catch(() => undefined);
    };
    runFlush();
    window.addEventListener("online", runFlush);
    return () => {
      window.removeEventListener("online", runFlush);
    };
  }, [client, embedConfig.embed, embedConfig.readonly, queryClient]);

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
          .catch(() => undefined),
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
      .catch(() => undefined);

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [router, tauriRuntime]);
}
