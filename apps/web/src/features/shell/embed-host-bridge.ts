import { buildDispatchPrompt } from "@inkade/ade-kit";
import {
  asDocumentId,
  isSafeExternalDeepLink,
  type AdeThreadBinding,
  type DocumentId,
  type EntityRef,
  type SelectionAnchor,
} from "@inkade/core";
import { inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import { QueryClientContext } from "@tanstack/react-query";
import { useCallback, useContext, useSyncExternalStore } from "react";
import { create } from "zustand";
import { getApiBaseUrl } from "../../lib/api.ts";
import { useEmbedConfig } from "../../lib/embed-config.ts";
import { useThemePreference } from "./preferences-store.ts";
import {
  type DispatchThreadTarget,
  useWorkspaceShellStore,
} from "./workspace-shell-store.ts";

export interface EmbedHostBridgeAdapter {
  readonly connected: boolean;
  readonly hostId: string | null;
  readonly canSpawnThread: boolean;
  readonly canOpenThread: boolean;
  readonly canCopyClipboard: boolean;
  readonly canOpenExternalUrl: boolean;
  readonly requestSpawnThread: (payload: {
    readonly documentId?: string | undefined;
    readonly documentTitle?: string | undefined;
    readonly target?: EntityRef | undefined;
    readonly entityTitle?: string | undefined;
    readonly nodeId?: string | null | undefined;
    readonly selectionAnchor?: SelectionAnchor | null | undefined;
    readonly prompt: string;
    readonly title: string;
    readonly projectRuleId?: string | undefined;
  }) => Promise<unknown>;
  readonly requestOpenThread: (binding: AdeThreadBinding) => Promise<unknown>;
  readonly requestCopy: (text: string) => Promise<boolean>;
  readonly requestOpenUrl: (url: string) => Promise<void>;
}

interface EmbedHostBridgeStoreState {
  readonly adapter: EmbedHostBridgeAdapter | null;
  readonly setAdapter: (adapter: EmbedHostBridgeAdapter | null) => void;
}

const useEmbedHostBridgeStore = create<EmbedHostBridgeStoreState>()((set) => ({
  adapter: null,
  setAdapter: (adapter) => set({ adapter }),
}));

export function registerEmbedHostBridge(adapter: EmbedHostBridgeAdapter | null): void {
  useEmbedHostBridgeStore.getState().setAdapter(adapter);
}

export interface EmbedRouteNavigator {
  readonly openDocument: (documentId: DocumentId) => void;
}

const embedRouteNavigators = new Set<EmbedRouteNavigator>();

export function registerEmbedRouteNavigator(navigator: EmbedRouteNavigator | null): void {
  if (!navigator) {
    embedRouteNavigators.clear();
    return;
  }
  embedRouteNavigators.add(navigator);
}

export function unregisterEmbedRouteNavigator(navigator: EmbedRouteNavigator): void {
  embedRouteNavigators.delete(navigator);
}

function getEmbedRouteNavigator(): EmbedRouteNavigator | null {
  let latest: EmbedRouteNavigator | null = null;
  for (const navigator of embedRouteNavigators) latest = navigator;
  return latest;
}

export interface ShellEnvironmentSnapshot {
  readonly embed: boolean;
  readonly readonly: boolean;
  readonly density: "comfortable" | "compact";
  readonly hostId: string | null;
  readonly effectiveTheme: "light" | "dark";
  readonly canSpawnThreadHost: boolean;
  readonly canOpenThreadHost: boolean;
  readonly documentBaseUrl: string;
  readonly activeRightRail: ReturnType<typeof useWorkspaceShellStore.getState>["activeRightRail"];
}

export function useShellEnvironment(): ShellEnvironmentSnapshot {
  const embedConfig = useEmbedConfig();
  const { effectiveTheme } = useThemePreference();
  const adapter = useEmbedHostBridgeStore((s) => s.adapter);
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);

  return {
    embed: embedConfig.embed,
    readonly: embedConfig.readonly,
    density: embedConfig.density,
    hostId: adapter?.hostId ?? embedConfig.hostId,
    effectiveTheme,
    canSpawnThreadHost: embedConfig.embed && Boolean(adapter?.canSpawnThread),
    canOpenThreadHost: embedConfig.embed && Boolean(adapter?.canOpenThread),
    documentBaseUrl: getApiBaseUrl(),
    activeRightRail: embedConfig.hideInspector ? null : activeRightRail,
  };
}

function useOptionalWhoamiReadOnly(): boolean {
  const queryClient = useContext(QueryClientContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!queryClient) return () => {};
      return queryClient.getQueryCache().subscribe(onStoreChange);
    },
    [queryClient],
  );
  const getSnapshot = useCallback(() => {
    if (!queryClient) return false;
    const whoami = queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami());
    return whoami?.scope?.permission === "read";
  }, [queryClient]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

export function resolveReadOnlyMode(override?: boolean, envReadOnly?: boolean): boolean {
  return Boolean(override ?? envReadOnly);
}

export function useReadOnlyMode(override?: boolean): boolean {
  const environment = useShellEnvironment();
  const isReadOnlyScope = useOptionalWhoamiReadOnly();
  return resolveReadOnlyMode(override, environment.readonly || isReadOnlyScope);
}

export function resolveThreadDispatchDefaultTitle(target: DispatchThreadTarget): string {
  return (
    target.defaultTitle?.trim() ||
    (target.nodeId || target.selectionAnchor
      ? target.excerpt.replace(/\s+/g, " ").trim().slice(0, 80)
      : "") ||
    target.title
  );
}

export function dispatchOrOpenThreadDialog(
  target: DispatchThreadTarget,
  openDialog: (target: DispatchThreadTarget) => void,
): void {
  const adapter = useEmbedHostBridgeStore.getState().adapter;
  if (adapter?.canSpawnThread) {
    const prompt = buildDispatchPrompt({
      adeKind: adapter.hostId ?? "any",
      target: target.target,
      targetTitle: target.title,
      ...(target.spaceId ? { spaceId: target.spaceId } : {}),
      ...(target.target.entityType === "document"
        ? {
            document: {
              id: asDocumentId(target.target.entityId),
              title: target.title,
              kind: target.nodeId ? "outline" : "article",
            },
          }
        : {}),
      node: target.nodeId
        ? { id: target.nodeId, contentMarkdown: target.excerpt, checked: false }
        : null,
      selectionAnchor: target.selectionAnchor,
      excerpt: target.excerpt,
    });
    const title = resolveThreadDispatchDefaultTitle(target);
    void adapter.requestSpawnThread({
      target: target.target,
      entityTitle: target.title,
      ...(target.target.entityType === "document"
        ? {
            documentId: target.target.entityId,
            documentTitle: target.title,
          }
        : {}),
      ...(target.nodeId !== undefined ? { nodeId: target.nodeId } : {}),
      ...(target.selectionAnchor !== undefined
        ? { selectionAnchor: target.selectionAnchor }
        : {}),
      prompt,
      title,
    });
    return;
  }
  openDialog(target);
}

export function openBindingInHostOrTab(binding: AdeThreadBinding): void {
  const adapter = useEmbedHostBridgeStore.getState().adapter;
  if (adapter?.canOpenThread) {
    void adapter.requestOpenThread(binding);
    return;
  }
  if (binding.deepLink && isSafeExternalDeepLink(binding.deepLink)) {
    openExternalUrlWithHostFallback(binding.deepLink);
    return;
  }
  if (binding.target.entityType === "document") {
    getEmbedRouteNavigator()?.openDocument(asDocumentId(binding.target.entityId));
  }
  useWorkspaceShellStore.getState().openInspectorTab("threads");
}

export async function copyTextWithHostFallback(text: string): Promise<boolean> {
  const adapter = useEmbedHostBridgeStore.getState().adapter;
  if (adapter?.canCopyClipboard) {
    return adapter.requestCopy(text);
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // intentional-fallback: best-effort check failed; treat as false
      return false;
    }
  }
  return false;
}

export function openExternalUrlWithHostFallback(url: string): void {
  if (!isSafeExternalDeepLink(url)) return;
  const adapter = useEmbedHostBridgeStore.getState().adapter;
  if (adapter?.canOpenExternalUrl) {
    void adapter.requestOpenUrl(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
