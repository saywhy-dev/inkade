import { readKvString, removeKvKey, writeKvString, type KvDriver } from "./kv.ts";

export type MobileAuthMode = "token" | "local-auto";

export interface StoredConnectionCredentials {
  readonly baseUrl: string;
  readonly authMode: MobileAuthMode;
  readonly token?: string | undefined;
}

const CREDENTIALS_STORE_KEY = "inkade.mobile.credentials.v1";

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

export function normalizeServerBaseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`.replace(
      /\/+$/,
      "",
    );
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
    if (obj.authMode !== "token" && obj.authMode !== "local-auto") return null;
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
      raw = await secure.getItemAsync(CREDENTIALS_STORE_KEY);
    } catch {
      raw = null;
    }
  }
  if (!raw) {
    raw = adapters?.kv ? adapters.kv.getItemSync(CREDENTIALS_STORE_KEY) : readKvString(CREDENTIALS_STORE_KEY);
  }
  if (!raw) return null;
  return parseStoredCredentialsJson(raw);
}

export async function saveCredentials(
  credentials: StoredConnectionCredentials,
  adapters?: CredentialsStorageAdapters,
): Promise<void> {
  const serialized = JSON.stringify({
    baseUrl: credentials.baseUrl.replace(/\/+$/, ""),
    authMode: credentials.authMode,
    ...(credentials.token ? { token: credentials.token } : {}),
  });
  const secure = await resolveSecureStoreFor(adapters);
  if (secure) {
    try {
      await secure.setItemAsync(CREDENTIALS_STORE_KEY, serialized);
      if (adapters?.kv) {
        adapters.kv.removeItemSync(CREDENTIALS_STORE_KEY);
      } else {
        removeKvKey(CREDENTIALS_STORE_KEY);
      }
      return;
    } catch {
      // Fall back to KV store when SecureStore fails at runtime.
    }
  }
  if (adapters?.kv) {
    adapters.kv.setItemSync(CREDENTIALS_STORE_KEY, serialized);
  } else {
    writeKvString(CREDENTIALS_STORE_KEY, serialized);
  }
}

export async function clearCredentials(adapters?: CredentialsStorageAdapters): Promise<void> {
  const secure = await resolveSecureStoreFor(adapters);
  if (secure) {
    await secure.deleteItemAsync(CREDENTIALS_STORE_KEY).catch(() => {});
  }
  if (adapters?.kv) {
    adapters.kv.removeItemSync(CREDENTIALS_STORE_KEY);
  } else {
    removeKvKey(CREDENTIALS_STORE_KEY);
  }
}
