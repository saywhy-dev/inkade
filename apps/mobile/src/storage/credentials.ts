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

/**
 * Thrown when saving secret credentials (`authMode === "token"` or any non-empty Bearer token)
 * while encrypted device SecureStore is unavailable or throws, preventing plaintext SQLite KV leaks.
 */
export class SecureStorageUnavailableError extends Error {
  readonly code = "SECURE_STORAGE_UNAVAILABLE" as const;

  constructor(
    message = "Encrypted device SecureStore is unavailable; refusing to store credentials in plaintext KV.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SecureStorageUnavailableError";
  }
}

function requiresSecureStorage(credentials: StoredConnectionCredentials): boolean {
  return (
    credentials.authMode === "token" ||
    (typeof credentials.token === "string" && credentials.token.length > 0)
  );
}

function serializeCredentials(credentials: StoredConnectionCredentials): string {
  return JSON.stringify({
    baseUrl: normalizeBaseUrl(credentials.baseUrl),
    authMode: credentials.authMode,
    ...(credentials.token ? { token: credentials.token } : {}),
  });
}

function readCredentialFromKv(adapters?: CredentialsStorageAdapters): string | null {
  return adapters?.kv
    ? adapters.kv.getItemSync(MOBILE_KV_KEYS.credentials)
    : readKvString(MOBILE_KV_KEYS.credentials);
}

function writeCredentialToKv(serialized: string, adapters?: CredentialsStorageAdapters): void {
  if (adapters?.kv) {
    adapters.kv.setItemSync(MOBILE_KV_KEYS.credentials, serialized);
  } else {
    writeKvString(MOBILE_KV_KEYS.credentials, serialized);
  }
}

function removeCredentialFromKv(adapters?: CredentialsStorageAdapters): void {
  if (adapters?.kv) {
    adapters.kv.removeItemSync(MOBILE_KV_KEYS.credentials);
  } else {
    removeKvKey(MOBILE_KV_KEYS.credentials);
  }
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
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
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
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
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
  const secure = await resolveSecureStoreFor(adapters);
  let secureOperational = secure !== null;
  if (secure) {
    try {
      const secureRaw = await secure.getItemAsync(MOBILE_KV_KEYS.credentials);
      if (secureRaw) {
        const parsed = parseStoredCredentialsJson(secureRaw);
        if (parsed) return parsed;
      }
    } catch {
      secureOperational = false;
    }
  }

  const kvRaw = readCredentialFromKv(adapters);
  if (!kvRaw) return null;
  const parsedKv = parseStoredCredentialsJson(kvRaw);
  if (!parsedKv) return null;

  if (!requiresSecureStorage(parsedKv)) {
    return parsedKv;
  }

  // Legacy plaintext token record discovered in KV: migrate into SecureStore when available,
  // or scrub immediately and fail closed if encrypted SecureStore is unavailable.
  if (secure && secureOperational) {
    try {
      await secure.setItemAsync(MOBILE_KV_KEYS.credentials, serializeCredentials(parsedKv));
      removeCredentialFromKv(adapters);
      return parsedKv;
    } catch {
      removeCredentialFromKv(adapters);
      return null;
    }
  }

  removeCredentialFromKv(adapters);
  return null;
}

export async function saveCredentials(
  credentials: StoredConnectionCredentials,
  adapters?: CredentialsStorageAdapters,
): Promise<void> {
  const needsSecure = requiresSecureStorage(credentials);
  const serialized = serializeCredentials(credentials);
  const secure = await resolveSecureStoreFor(adapters);

  if (secure) {
    try {
      await secure.setItemAsync(MOBILE_KV_KEYS.credentials, serialized);
      removeCredentialFromKv(adapters);
      return;
    } catch (err) {
      if (needsSecure) {
        throw new SecureStorageUnavailableError(
          "Encrypted device SecureStore write failed; refusing to store token in plaintext KV.",
          { cause: err },
        );
      }
    }
  } else if (needsSecure) {
    throw new SecureStorageUnavailableError();
  }

  writeCredentialToKv(serialized, adapters);
}

export async function clearCredentials(adapters?: CredentialsStorageAdapters): Promise<void> {
  const secure = await resolveSecureStoreFor(adapters);
  if (secure) {
    await secure.deleteItemAsync(MOBILE_KV_KEYS.credentials).catch(() => { /* best-effort SecureStore key cleanup */ });
  }
  removeCredentialFromKv(adapters);
}
