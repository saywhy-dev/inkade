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
import {
  flushPendingNewDocOfflineQueue,
  resolveNewDocWorkspaceScope,
} from "../../features/shell/new-doc-draft.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { navigateWorkspacePath } from "./route-meta-resolver.ts";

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
    const register = (maybePromise: Promise<() => void> | (() => void)) => {
      void Promise.resolve(maybePromise)
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch(() => undefined);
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

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [router, tauriRuntime]);
}
