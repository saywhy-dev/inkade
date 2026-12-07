import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { create } from "zustand";
import type { MobileFetchStatus } from "../api/native-http-bridge.ts";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvBoolean, writeKvBoolean } from "../storage/kv.ts";
import { clearCachedWhoami, saveCachedWhoami } from "./whoami-cache.ts";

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

export interface MobileToastItem {
  readonly id: string;
  readonly message: string;
  readonly tone: "default" | "success" | "warning" | "error";
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void | Promise<void>) | undefined;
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
  readonly isOnline: boolean;
  readonly fetchStatus: MobileFetchStatus;
  readonly bundledShellOrigin: string | null;
  readonly bundledShellResolved: boolean;
  readonly isSyncingQueue: boolean;
  readonly pendingMutationCount: number;
  readonly deadLetterMutationCount: number;
  readonly hapticsEnabled: boolean;
  readonly webSurfaceBg: string | null;
  readonly webSurfaceIsDark: boolean | null;
  readonly pendingWebPath: string | null;
  readonly webRefreshNonce: number;
  readonly toasts: readonly MobileToastItem[];

  setConnectionBooting: () => void;
  setConnectionUnconfigured: () => void;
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
  clearConnection: () => void;
  setIsOnline: (online: boolean) => void;
  setFetchStatus: (status: MobileFetchStatus) => void;
  setBundledShellOrigin: (origin: string | null) => void;
  setSyncState: (syncing: boolean, pendingCount?: number, deadLetterCount?: number) => void;
  setPendingMutationCount: (count: number) => void;
  setDeadLetterMutationCount: (count: number) => void;
  setHapticsEnabled: (enabled: boolean) => void;
  setWebSurfaceTheme: (isDark: boolean, backgroundColor: string) => void;
  requestWebNavigation: (path: string) => void;
  consumePendingWebPath: () => void;
  bumpWebRefresh: () => void;
  showToast: (input: Omit<MobileToastItem, "id">, durationMs?: number) => string;
  dismissToast: (id: string) => void;
}

export const useAppStore = create<MobileAppState>((set, get) => ({
  connection: { status: "booting" },
  isOnline: true,
  fetchStatus: "idle",
  bundledShellOrigin: null,
  bundledShellResolved: false,
  isSyncingQueue: false,
  pendingMutationCount: 0,
  deadLetterMutationCount: 0,
  hapticsEnabled: readKvBoolean(MOBILE_KV_KEYS.haptics, true),
  webSurfaceBg: null,
  webSurfaceIsDark: null,
  pendingWebPath: null,
  webRefreshNonce: 0,
  toasts: [],

  setConnectionBooting: () => set({ connection: { status: "booting" } }),

  setConnectionUnconfigured: () => {
    clearCachedWhoami();
    set({ connection: { status: "unconfigured" } });
  },

  setConnectionConnecting: (baseUrl, authMode, token) =>
    set({
      connection: {
        status: "connecting",
        baseUrl,
        authMode,
        token: token ?? null,
      },
    }),

  setConnectionReady: (input) => {
    saveCachedWhoami(input.whoami, { baseUrl: input.baseUrl, authMode: input.authMode });
    set({
      connection: {
        status: "connected",
        baseUrl: input.baseUrl,
        authMode: input.authMode,
        token: input.token ?? null,
        whoami: input.whoami,
      },
    });
  },

  setConnectionOfflineReady: (input) =>
    set({
      connection: {
        status: "connected",
        baseUrl: input.baseUrl,
        authMode: input.authMode,
        token: input.token ?? null,
        whoami: input.whoami,
      },
      isOnline: false,
    }),

  setConnectionError: (message) => {
    clearCachedWhoami();
    set({
      connection: {
        status: "error",
        message,
      },
    });
  },

  clearConnection: () => {
    clearAllToastTimers();
    clearCachedWhoami();
    set({
      connection: { status: "unconfigured" },
      webSurfaceBg: null,
      webSurfaceIsDark: null,
      pendingWebPath: null,
      pendingMutationCount: 0,
      deadLetterMutationCount: 0,
      isSyncingQueue: false,
      fetchStatus: "idle",
      toasts: [],
    });
  },

  setIsOnline: (online) => set({ isOnline: online }),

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

  setWebSurfaceTheme: (isDark, backgroundColor) =>
    set({ webSurfaceIsDark: isDark, webSurfaceBg: backgroundColor }),

  requestWebNavigation: (path) => set({ pendingWebPath: path }),

  consumePendingWebPath: () => set({ pendingWebPath: null }),

  bumpWebRefresh: () => set((prev) => ({ webRefreshNonce: prev.webRefreshNonce + 1 })),

  showToast: (input, durationMs = input.onAction ? 5000 : 2800) => {
    const id = `toast_${++toastSeq}`;
    const item: MobileToastItem = { id, ...input };
    set((prev) => {
      const evicted = prev.toasts.length > 2 ? prev.toasts.slice(0, prev.toasts.length - 2) : [];
      for (const dropped of evicted) {
        clearToastTimer(dropped.id);
      }
      return { toasts: [...prev.toasts.slice(-2), item] };
    });
    const timer = setTimeout(() => {
      toastTimers.delete(id);
      get().dismissToast(id);
    }, durationMs);
    toastTimers.set(id, timer);
    return id;
  },

  dismissToast: (id) => {
    clearToastTimer(id);
    set((prev) => ({
      toasts: prev.toasts.filter((t) => t.id !== id),
    }));
  },
}));
