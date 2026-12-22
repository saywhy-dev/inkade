import { asWorkspaceId, type WorkspaceId } from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { create } from "zustand";
import type { MobileFetchStatus } from "../api/mobile-http-transport.ts";
import {
  deriveMobileSessionMode,
  type MobileSessionMode,
} from "../shell/mobile-session-mode.ts";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import {
  readKvBoolean,
  readKvString,
  removeKvKey,
  writeKvBoolean,
  writeKvString,
} from "../storage/kv.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";
import { clearCachedWhoami, saveCachedWhoami } from "./whoami-cache.ts";

export { deriveMobileSessionMode, type MobileSessionMode };

function readStoredActiveWorkspaceId(): WorkspaceId | null {
  const raw = readKvString(MOBILE_KV_KEYS.activeWorkspaceId);
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? asWorkspaceId(trimmed) : null;
}

export type ConnectionState =
  | { readonly status: "booting" }
  | { readonly status: "unconfigured" }
  | {
      readonly status: "connecting";
      readonly baseUrl: string;
      readonly authMode: MobileAuthMode;
      readonly token: string | null;
    }
  | {
      readonly status: "connected";
      readonly baseUrl: string;
      readonly authMode: MobileAuthMode;
      readonly token: string | null;
      readonly whoami: WhoAmIScopeResponse;
    }
  | {
      readonly status: "error";
      readonly message: string;
    };

export type MobileToastTone = "default" | "success" | "warning" | "error";
export type MobileToastHapticMode = "auto" | "none" | "success" | "warning" | "error";
export type MobileToastDismissReason = "timeout" | "dismiss" | "undo" | "action";

export interface MobileToastItem {
  readonly id: string;
  readonly message: string;
  readonly tone: MobileToastTone;
  readonly undoLabel?: string | undefined;
  readonly onUndo?: (() => void | Promise<void>) | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void | Promise<void>) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly haptic?: MobileToastHapticMode | undefined;
  readonly testID?: string | undefined;
}

let toastSeq = 0;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearToastTimer(id: string): void {
  const handle = toastTimers.get(id);
  if (handle !== undefined) {
    clearTimeout(handle);
    toastTimers.delete(id);
  }
}

function clearAllToastTimers(): void {
  for (const handle of toastTimers.values()) {
    clearTimeout(handle);
  }
  toastTimers.clear();
}

export interface MobileAppState {
  readonly connection: ConnectionState;
  readonly sessionMode: MobileSessionMode | null;
  readonly activeLocalVaultId: LocalVaultId | null;
  readonly protocolMismatchBlocked: boolean;
  readonly sessionExpired: boolean;
  readonly sessionExpiredMessage: string | null;
  readonly activeWorkspaceId: WorkspaceId | null;
  readonly isOnline: boolean;
  readonly needsBootstrapRecovery: boolean;
  readonly fetchStatus: MobileFetchStatus;
  readonly bundledShellOrigin: string | null;
  readonly bundledShellResolved: boolean;
  readonly isSyncingQueue: boolean;
  readonly pendingMutationCount: number;
  readonly deadLetterMutationCount: number;
  readonly hapticsEnabled: boolean;
  readonly readerToolbarPinned: boolean;
  readonly webRefreshNonce: number;
  readonly toasts: readonly MobileToastItem[];
  readonly activeModalIds: readonly string[];

  setConnectionBooting: () => void;
  setConnectionUnconfigured: () => void;
  setLocalVaultSession: (vaultId: LocalVaultId) => void;
  setConnectionConnecting: (baseUrl: string, authMode: MobileAuthMode, token?: string) => void;
  setConnectionReady: (input: {
    readonly baseUrl: string;
    readonly authMode: MobileAuthMode;
    readonly token?: string | undefined;
    readonly whoami: WhoAmIScopeResponse;
  }) => void;
  setConnectionOfflineReady: (input: {
    readonly baseUrl: string;
    readonly authMode: MobileAuthMode;
    readonly token?: string | undefined;
    readonly whoami: WhoAmIScopeResponse;
  }) => void;
  setConnectionError: (message: string) => void;
  setSessionExpired: (expired: boolean, message?: string | null) => void;
  setProtocolMismatchBlocked: (blocked: boolean) => void;
  setActiveWorkspaceId: (workspaceId: WorkspaceId | null) => void;
  clearConnection: () => void;
  setIsOnline: (online: boolean) => void;
  setFetchStatus: (status: MobileFetchStatus) => void;
  setBundledShellOrigin: (origin: string | null) => void;
  setSyncState: (syncing: boolean, pendingCount?: number, deadLetterCount?: number) => void;
  setPendingMutationCount: (count: number) => void;
  setDeadLetterMutationCount: (count: number) => void;
  setHapticsEnabled: (enabled: boolean) => void;
  setReaderToolbarPinned: (pinned: boolean) => void;
  bumpWebRefresh: () => void;
  showToast: (input: Omit<MobileToastItem, "id">, durationMs?: number) => string;
  dismissToast: (id: string, reason?: MobileToastDismissReason) => void;
  pushActiveModal: (id: string) => void;
  removeActiveModal: (id: string) => void;
}

export const useAppStore = create<MobileAppState>((set, get) => ({
  connection: { status: "booting" },
  sessionMode: null,
  activeLocalVaultId: null,
  protocolMismatchBlocked: false,
  sessionExpired: false,
  sessionExpiredMessage: null,
  activeWorkspaceId: readStoredActiveWorkspaceId(),
  isOnline: true,
  needsBootstrapRecovery: false,
  fetchStatus: "idle",
  bundledShellOrigin: null,
  bundledShellResolved: false,
  isSyncingQueue: false,
  pendingMutationCount: 0,
  deadLetterMutationCount: 0,
  hapticsEnabled: readKvBoolean(MOBILE_KV_KEYS.haptics, true),
  readerToolbarPinned: readKvBoolean(MOBILE_KV_KEYS.readerToolbarPinned, false),
  webRefreshNonce: 0,
  toasts: [],
  activeModalIds: [],

  setConnectionBooting: () =>
    set({
      connection: { status: "booting" },
      sessionMode: null,
      activeLocalVaultId: null,
      protocolMismatchBlocked: false,
      sessionExpired: false,
      sessionExpiredMessage: null,
      needsBootstrapRecovery: false,
    }),

  setConnectionUnconfigured: () => {
    clearCachedWhoami();
    set({
      connection: { status: "unconfigured" },
      sessionMode: null,
      activeLocalVaultId: null,
      protocolMismatchBlocked: false,
      sessionExpired: false,
      sessionExpiredMessage: null,
      needsBootstrapRecovery: false,
    });
  },

  setLocalVaultSession: (vaultId) => {
    clearCachedWhoami();
    set((prev) => ({
      connection: { status: "unconfigured" },
      sessionMode: deriveMobileSessionMode({
        hasRemoteCredentials: false,
        hasActiveLocalVault: true,
        isOnline: false,
        sessionExpired: false,
        protocolMismatchBlocked: prev.protocolMismatchBlocked,
        remoteBootSucceeded: false,
        hasOfflineCachedWhoami: false,
      }),
      activeLocalVaultId: vaultId,
      protocolMismatchBlocked: prev.protocolMismatchBlocked,
      sessionExpired: false,
      sessionExpiredMessage: null,
      needsBootstrapRecovery: false,
      pendingMutationCount: 0,
      deadLetterMutationCount: 0,
      isSyncingQueue: false,
      fetchStatus: "idle",
    }));
  },

  setConnectionConnecting: (baseUrl, authMode, token) =>
    set({
      connection: {
        status: "connecting",
        baseUrl,
        authMode,
        token: token ?? null,
      },
      sessionMode: null,
      activeLocalVaultId: null,
    }),

  setConnectionReady: (input) => {
    saveCachedWhoami(input.whoami, { baseUrl: input.baseUrl, authMode: input.authMode });
    set((prev) => ({
      connection: {
        status: "connected",
        baseUrl: input.baseUrl,
        authMode: input.authMode,
        token: input.token ?? null,
        whoami: input.whoami,
      },
      sessionMode: deriveMobileSessionMode({
        hasRemoteCredentials: true,
        hasActiveLocalVault: false,
        isOnline: true,
        sessionExpired: false,
        protocolMismatchBlocked: prev.protocolMismatchBlocked,
        remoteBootSucceeded: true,
        hasOfflineCachedWhoami: true,
      }),
      activeLocalVaultId: null,
      sessionExpired: false,
      sessionExpiredMessage: null,
      needsBootstrapRecovery: false,
      fetchStatus: "idle",
    }));
  },

  setConnectionOfflineReady: (input) =>
    set((prev) => ({
      connection: {
        status: "connected",
        baseUrl: input.baseUrl,
        authMode: input.authMode,
        token: input.token ?? null,
        whoami: input.whoami,
      },
      sessionMode: deriveMobileSessionMode({
        hasRemoteCredentials: true,
        hasActiveLocalVault: false,
        isOnline: false,
        sessionExpired: false,
        protocolMismatchBlocked: prev.protocolMismatchBlocked,
        remoteBootSucceeded: false,
        hasOfflineCachedWhoami: true,
      }),
      activeLocalVaultId: null,
      sessionExpired: false,
      sessionExpiredMessage: null,
      isOnline: false,
      needsBootstrapRecovery: true,
    })),

  setConnectionError: (message) => {
    clearCachedWhoami();
    set((prev) => ({
      connection: {
        status: "error",
        message,
      },
      sessionMode: prev.sessionExpired
        ? deriveMobileSessionMode({
            hasRemoteCredentials: true,
            hasActiveLocalVault: false,
            isOnline: prev.isOnline,
            sessionExpired: true,
            protocolMismatchBlocked: prev.protocolMismatchBlocked,
            remoteBootSucceeded: false,
            hasOfflineCachedWhoami: false,
          })
        : null,
      activeLocalVaultId: null,
      needsBootstrapRecovery: false,
    }));
  },

  setSessionExpired: (expired, message) =>
    set((prev) => ({
      sessionExpired: expired,
      sessionExpiredMessage: expired ? (message ?? null) : null,
      sessionMode: deriveMobileSessionMode({
        hasRemoteCredentials: expired || prev.connection.status === "connected",
        hasActiveLocalVault: prev.activeLocalVaultId !== null,
        isOnline: prev.isOnline,
        sessionExpired: expired,
        protocolMismatchBlocked: prev.protocolMismatchBlocked,
        remoteBootSucceeded: prev.connection.status === "connected" && !prev.needsBootstrapRecovery,
        hasOfflineCachedWhoami: prev.connection.status === "connected",
      }),
    })),

  setProtocolMismatchBlocked: (blocked) =>
    set((prev) => {
      if (prev.sessionMode === "local_only" && blocked) {
        return prev;
      }
      return {
        protocolMismatchBlocked: blocked,
        sessionMode: deriveMobileSessionMode({
          hasRemoteCredentials: prev.connection.status === "connected" || prev.sessionExpired,
          hasActiveLocalVault: prev.activeLocalVaultId !== null,
          isOnline: prev.isOnline,
          sessionExpired: prev.sessionExpired,
          protocolMismatchBlocked: blocked,
          remoteBootSucceeded:
            prev.connection.status === "connected" && !prev.needsBootstrapRecovery,
          hasOfflineCachedWhoami: prev.connection.status === "connected",
        }),
      };
    }),

  setActiveWorkspaceId: (workspaceId) => {
    const clean =
      typeof workspaceId === "string" && workspaceId.trim().length > 0
        ? asWorkspaceId(workspaceId.trim())
        : null;
    if (clean) {
      writeKvString(MOBILE_KV_KEYS.activeWorkspaceId, clean);
    } else {
      removeKvKey(MOBILE_KV_KEYS.activeWorkspaceId);
    }
    set({ activeWorkspaceId: clean });
  },

  clearConnection: () => {
    clearAllToastTimers();
    clearCachedWhoami();
    removeKvKey(MOBILE_KV_KEYS.activeWorkspaceId);
    set({
      connection: { status: "unconfigured" },
      sessionMode: null,
      activeLocalVaultId: null,
      protocolMismatchBlocked: false,
      sessionExpired: false,
      sessionExpiredMessage: null,
      needsBootstrapRecovery: false,
      activeWorkspaceId: null,
      pendingMutationCount: 0,
      deadLetterMutationCount: 0,
      isSyncingQueue: false,
      fetchStatus: "idle",
      toasts: [],
    });
  },

  setIsOnline: (online) =>
    set((prev) => {
      if (prev.sessionMode === "bound_online" || prev.sessionMode === "bound_offline") {
        return {
          isOnline: online,
          sessionMode: deriveMobileSessionMode({
            hasRemoteCredentials: true,
            hasActiveLocalVault: false,
            isOnline: online,
            sessionExpired: prev.sessionExpired,
            protocolMismatchBlocked: prev.protocolMismatchBlocked,
            remoteBootSucceeded:
              prev.connection.status === "connected" && !prev.needsBootstrapRecovery,
            hasOfflineCachedWhoami: prev.connection.status === "connected",
          }),
        };
      }
      return { isOnline: online };
    }),

  setFetchStatus: (fetchStatus) => set({ fetchStatus }),

  setBundledShellOrigin: (bundledShellOrigin) =>
    set({ bundledShellOrigin, bundledShellResolved: true }),

  setSyncState: (syncing, pendingCount, deadLetterCount) =>
    set((prev) => ({
      isSyncingQueue: syncing,
      pendingMutationCount: pendingCount ?? prev.pendingMutationCount,
      deadLetterMutationCount: deadLetterCount ?? prev.deadLetterMutationCount,
    })),

  setPendingMutationCount: (count) => set({ pendingMutationCount: count }),

  setDeadLetterMutationCount: (count) => set({ deadLetterMutationCount: count }),

  setHapticsEnabled: (enabled) => {
    writeKvBoolean(MOBILE_KV_KEYS.haptics, enabled);
    set({ hapticsEnabled: enabled });
  },

  setReaderToolbarPinned: (pinned) => {
    writeKvBoolean(MOBILE_KV_KEYS.readerToolbarPinned, pinned);
    set({ readerToolbarPinned: pinned });
  },

  bumpWebRefresh: () => set((prev) => ({ webRefreshNonce: prev.webRefreshNonce + 1 })),

  showToast: (input, durationMs = input.onUndo || input.onAction ? 5000 : 2800) => {
    const id = `toast_${++toastSeq}`;
    const item: MobileToastItem = { id, ...input };
    let evicted: readonly MobileToastItem[] = [];
    set((prev) => {
      evicted = prev.toasts.length > 2 ? prev.toasts.slice(0, prev.toasts.length - 2) : [];
      for (const dropped of evicted) {
        clearToastTimer(dropped.id);
      }
      return { toasts: [...prev.toasts.slice(-2), item] };
    });
    for (const dropped of evicted) {
      if (dropped.onDismiss) {
        try {
          dropped.onDismiss();
        } catch (err) {
          console.warn("[app-store] toast onDismiss error", err);
        }
      }
    }
    const timer = setTimeout(() => {
      toastTimers.delete(id);
      get().dismissToast(id, "timeout");
    }, durationMs);
    toastTimers.set(id, timer);
    return id;
  },

  dismissToast: (id, reason = "dismiss") => {
    const target = get().toasts.find((item) => item.id === id);
    clearToastTimer(id);
    set((prev) => ({
      toasts: prev.toasts.filter((t) => t.id !== id),
    }));
    if (target?.onDismiss && (reason === "timeout" || reason === "dismiss")) {
      try {
        target.onDismiss();
      } catch (err) {
        console.warn("[app-store] toast onDismiss error", err);
      }
    }
  },

  pushActiveModal: (id) =>
    set((prev) => ({
      activeModalIds: [...prev.activeModalIds.filter((existing) => existing !== id), id],
    })),

  removeActiveModal: (id) =>
    set((prev) => {
      if (!prev.activeModalIds.includes(id)) return prev;
      return {
        activeModalIds: prev.activeModalIds.filter((existing) => existing !== id),
      };
    }),
}));
