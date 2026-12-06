import { isEnumValue, normalizeBaseUrl } from "@inkade/core";
import { normalizeServerBaseUrl } from "../lib/url.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, writeKvString, type KvDriver } from "./kv.ts";

export const MOBILE_AUTH_MODES = ["token", "local-auto"] as const;
export type MobileAuthMode = (typeof MOBILE_AUTH_MODES)[number];

export function isMobileAuthMode(value: unknown): value is MobileAuthMode {
  return isEnumValue(MOBILE_AUTH_MODES, value);
}

export interface StoredConnectionCredentials {
  readonly baseUrl: string;
  readonly authMode: MobileAuthMode;
  readonly token?: string | undefined;
}

export interface SecureStoreLike {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export interface CredentialsStorageAdapters {
  readonly secureStore?: SecureStoreLike | null | undefined;
  readonly kv?: KvDriver | undefined;
}

async function resolveSecureStore(): Promise<SecureStoreLike | null> {
  try {
    const mod = (await import("expo-secure-store")) as SecureStoreLike & {
      isAvailableAsync?: () => Promise<boolean>;
    };
    if (mod.isAvailableAsync) {
      const available = await mod.isAvailableAsync();
      if (!available) return null;
    }
    return mod;
  } catch {
    return null;
  }
}

function parseStoredCredentialsJson(raw: string): StoredConnectionCredentials | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    const obj = data as { baseUrl?: unknown; authMode?: unknown; token?: unknown };
    if (typeof obj.baseUrl !== "string") return null;
    const normalized = normalizeServerBaseUrl(obj.baseUrl);
    if (!normalized) return null;
    if (!isMobileAuthMode(obj.authMode)) return null;
    const token = typeof obj.token === "string" && obj.token.length > 0 ? obj.token : undefined;
    return {
      baseUrl: normalized,
      authMode: obj.authMode,
      ...(token ? { token } : {}),
    };
  } catch {
    return null;
  }
}

async function resolveSecureStoreFor(
  adapters?: CredentialsStorageAdapters,
): Promise<SecureStoreLike | null> {
  if (adapters && "secureStore" in adapters) {
    return adapters.secureStore ?? null;
  }
  return resolveSecureStore();
}

export async function loadCredentials(
  adapters?: CredentialsStorageAdapters,
): Promise<StoredConnectionCredentials | null> {
  let raw: string | null = null;
  const secure = await resolveSecureStoreFor(adapters);
  if (secure) {
    try {
      raw = await secure.getItemAsync(MOBILE_KV_KEYS.credentials);
    } catch {
      raw = null;
    }
  }
  if (!raw) {
    raw = adapters?.kv
      ? adapters.kv.getItemSync(MOBILE_KV_KEYS.credentials)
      : readKvString(MOBILE_KV_KEYS.credentials);
  }
  if (!raw) return null;
  return parseStoredCredentialsJson(raw);
}

export async function saveCredentials(
  credentials: StoredConnectionCredentials,
  adapters?: CredentialsStorageAdapters,
): Promise<void> {
  const serialized = JSON.stringify({
    baseUrl: normalizeBaseUrl(credentials.baseUrl),
    authMode: credentials.authMode,
    ...(credentials.token ? { token: credentials.token } : {}),
  });
  const secure = await resolveSecureStoreFor(adapters);
  if (secure) {
    try {
      await secure.setItemAsync(MOBILE_KV_KEYS.credentials, serialized);
      if (adapters?.kv) {
        adapters.kv.removeItemSync(MOBILE_KV_KEYS.credentials);
      } else {
        removeKvKey(MOBILE_KV_KEYS.credentials);
      }
      return;
    } catch {
      // Fall back to KV store when SecureStore fails at runtime.
    }
  }
  if (adapters?.kv) {
    adapters.kv.setItemSync(MOBILE_KV_KEYS.credentials, serialized);
  } else {
    writeKvString(MOBILE_KV_KEYS.credentials, serialized);
  }
}

export async function clearCredentials(adapters?: CredentialsStorageAdapters): Promise<void> {
  const secure = await resolveSecureStoreFor(adapters);
  if (secure) {
    await secure.deleteItemAsync(MOBILE_KV_KEYS.credentials).catch(() => { /* best-effort SecureStore key cleanup */ });
  }
  if (adapters?.kv) {
    adapters.kv.removeItemSync(MOBILE_KV_KEYS.credentials);
  } else {
    removeKvKey(MOBILE_KV_KEYS.credentials);
  }
}
