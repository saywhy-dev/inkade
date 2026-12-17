import { safeDecodeUriComponent } from "@inkade/core";

export const OFFLINE_SHELL_IOS_ORIGIN = "inkade-app://localhost" as const;
export const OFFLINE_SHELL_ANDROID_ORIGIN = "https://appassets.androidplatform.net" as const;

export const ALLOWED_OFFLINE_SCHEME_METHODS = ["GET", "HEAD"] as const;
export const MAX_SECURE_RANDOM_BYTES = 65_536 as const;

const ATTACHMENT_DOWNLOAD_PATH_PATTERN = /^\/api\/v1\/attachments\/[A-Za-z0-9_-]+\/download$/;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_REVERSE_TABLE = new Int16Array(256).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_REVERSE_TABLE[BASE64_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Pure-JS RFC 4648 base64 decoder with zero `Buffer` or `atob` dependency (Hermes-safe).
 */
export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  if (clean.length === 0) return new Uint8Array(0);

  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;

  const outputLength = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  const out = new Uint8Array(outputLength);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_REVERSE_TABLE[clean.charCodeAt(i)] ?? 0;
    const c1 = BASE64_REVERSE_TABLE[clean.charCodeAt(i + 1)] ?? 0;
    const c2Char = clean.charAt(i + 2);
    const c3Char = clean.charAt(i + 3);
    const c2 =
      c2Char === "=" || c2Char === "" ? 0 : (BASE64_REVERSE_TABLE[c2Char.charCodeAt(0)] ?? 0);
    const c3 =
      c3Char === "=" || c3Char === "" ? 0 : (BASE64_REVERSE_TABLE[c3Char.charCodeAt(0)] ?? 0);

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < outputLength) out[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outputLength) out[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outputLength) out[outIdx++] = triple & 0xff;
  }

  return out;
}

export interface NativeHttpRequestInput {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly bodyBase64?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface NativeHttpResponseResult {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBase64: string;
}

export interface InkadeOfflineShellNativeConfig {
  readonly attachmentsDir?: string | undefined;
  readonly sqliteDbPath?: string | undefined;
  readonly serverBaseUrl?: string | undefined;
}

export interface InkadeOfflineShellNativeModule {
  getRandomBytesBase64?(size: number): string;
  hasBundledWebDist(): Promise<boolean>;
  configure(config: InkadeOfflineShellNativeConfig): Promise<void>;
  releaseSqliteDbPath?(): Promise<void>;
  verifyDatabaseFilesRemoved?(dbNameOrPath: string): Promise<readonly string[]>;
  clearWebViewStorage?(): Promise<boolean | void>;
  performHttpRequest?(input: NativeHttpRequestInput): Promise<NativeHttpResponseResult>;
}

let cachedNativeModule: InkadeOfflineShellNativeModule | null | undefined;

export function resetOfflineShellNativeModuleCache(): void {
  cachedNativeModule = undefined;
}

function resolveNativeModuleSync(): InkadeOfflineShellNativeModule | null {
  if (cachedNativeModule !== undefined) {
    return cachedNativeModule;
  }
  try {
    // Metro requires a literal synchronous require() so non-RN Bun tests fall back cleanly when RN Flow syntax cannot parse.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expo = require("expo") as {
      requireOptionalNativeModule?: <T>(name: string) => T | null;
    };
    if (typeof expo.requireOptionalNativeModule === "function") {
      cachedNativeModule =
        expo.requireOptionalNativeModule<InkadeOfflineShellNativeModule>(
          "InkadeOfflineShellModule",
        ) ?? null;
      return cachedNativeModule;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveNativeModule(): Promise<InkadeOfflineShellNativeModule | null> {
  const syncMod = resolveNativeModuleSync();
  if (syncMod !== null) {
    return syncMod;
  }
  if (cachedNativeModule !== undefined) {
    return cachedNativeModule;
  }
  try {
    const expo = await import("expo");
    if (typeof expo.requireOptionalNativeModule === "function") {
      cachedNativeModule =
        expo.requireOptionalNativeModule<InkadeOfflineShellNativeModule>(
          "InkadeOfflineShellModule",
        ) ?? null;
      return cachedNativeModule;
    }
    return null;
  } catch {
    // Non-native test runtimes (Bun/Node) do not mount Expo native modules or Metro transforms.
    return null;
  }
}

/**
 * Synchronously generates `size` cryptographically secure random bytes (`1..65536`) using the
 * native OS CSPRNG (`java.security.SecureRandom` on Android / `SecRandomCopyBytes` on iOS).
 * Returns `null` when the native module is unavailable or inputs are out of range.
 */
export function getSecureRandomBytes(
  size: number,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Uint8Array | null {
  if (!Number.isInteger(size) || size < 1 || size > MAX_SECURE_RANDOM_BYTES) {
    return null;
  }
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : resolveNativeModuleSync();
  if (!nativeMod || typeof nativeMod.getRandomBytesBase64 !== "function") {
    return null;
  }
  try {
    const encoded = nativeMod.getRandomBytesBase64(size);
    if (typeof encoded !== "string" || encoded.length === 0) {
      return null;
    }
    const decoded = decodeBase64ToUint8Array(encoded);
    return decoded.byteLength === size ? decoded : null;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

/**
 * Resolves the canonical bundled WebView origin for iOS (`inkade-app://localhost`)
 * or Android (`https://appassets.androidplatform.net`).
 */
export function resolveOfflineShellOrigin(platform: string): string {
  return platform.trim().toLowerCase() === "android"
    ? OFFLINE_SHELL_ANDROID_ORIGIN
    : OFFLINE_SHELL_IOS_ORIGIN;
}

/**
 * Enforces the strict read-only HTTP method contract on the bundled static shell scheme
 * (`WKURLSchemeHandler` / `WebViewAssetLoader`): ONLY `GET` and `HEAD` are permitted.
 */
export function isAllowedOfflineSchemeMethod(method: string): boolean {
  const normalized = method.trim().toUpperCase();
  return normalized === "GET" || normalized === "HEAD";
}

function hasUnsafePathSegment(pathname: string): boolean {
  const segments = pathname.split("/");
  for (const rawSeg of segments) {
    if (rawSeg === "." || rawSeg === "..") {
      return true;
    }
    const decodedSeg = safeDecodeUriComponent(rawSeg);
    if (decodedSeg === null) {
      return true;
    }
    if (
      decodedSeg === "." ||
      decodedSeg === ".." ||
      decodedSeg.includes("/") ||
      decodedSeg.includes("\\") ||
      decodedSeg.includes("\0")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a pathname requested from the bundled offline shell scheme is either:
 * 1. A safe static shell asset or SPA client path (with zero traversal / encoded escapes), or
 * 2. The exact read-only attachment download endpoint `/api/v1/attachments/:id/download`.
 * All other `/api/*` endpoints (sync, mutations, auth) MUST go through the Native HTTP bridge.
 */
export function isOfflineShellPathAllowed(pathname: string): boolean {
  if (typeof pathname !== "string" || pathname.length === 0) {
    return false;
  }
  if (/[\0\r\n\\]/.test(pathname)) {
    return false;
  }

  const pathOnly = pathname.split(/[?#]/, 1)[0] ?? "";
  if (!pathOnly.startsWith("/") || pathOnly.startsWith("//")) {
    return false;
  }
  if (/%00|%5c/i.test(pathOnly)) {
    return false;
  }
  if (hasUnsafePathSegment(pathOnly)) {
    return false;
  }

  const decodedOnce = safeDecodeUriComponent(pathOnly);
  if (decodedOnce === null || /[\0\r\n\\]/.test(decodedOnce) || hasUnsafePathSegment(decodedOnce)) {
    return false;
  }

  const decodedTwice = safeDecodeUriComponent(decodedOnce);
  if (decodedTwice === null || /[\0\r\n\\]/.test(decodedTwice) || hasUnsafePathSegment(decodedTwice)) {
    return false;
  }

  const canonicalPath = decodedOnce.replace(/\/{2,}/g, "/");
  if (canonicalPath === "/api" || canonicalPath.startsWith("/api/")) {
    return ATTACHMENT_DOWNLOAD_PATH_PATTERN.test(canonicalPath);
  }

  return true;
}

export async function isInkadeOfflineShellAvailable(): Promise<boolean> {
  return (await resolveNativeModule()) !== null;
}

export async function hasBundledWebDist(): Promise<boolean> {
  const nativeMod = await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.hasBundledWebDist !== "function") {
    return false;
  }
  try {
    return await nativeMod.hasBundledWebDist();
  } catch {
    // Graceful fallback to remote shell if bundled asset inspection fails.
    return false;
  }
}

export async function resolveOfflineShellEntryUrl(platform?: string): Promise<string | null> {
  if (!(await hasBundledWebDist())) {
    return null;
  }
  let targetPlatform = platform;
  if (!targetPlatform) {
    try {
      const expo = await import("expo");
      targetPlatform = expo.Platform.OS;
    } catch {
      // Non-native test runtimes default to iOS origin when platform is omitted.
      targetPlatform = "ios";
    }
  }
  return `${resolveOfflineShellOrigin(targetPlatform)}/index.html`;
}

export async function configureOfflineShellNativeConfig(
  config: InkadeOfflineShellNativeConfig,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<void> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.configure !== "function") {
    return;
  }
  await nativeMod.configure(config);
}

export async function releaseSqliteDbPath(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<void> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.releaseSqliteDbPath !== "function") {
    return;
  }
  await nativeMod.releaseSqliteDbPath();
}

export async function verifySqliteDatabaseFilesRemoved(
  dbNameOrPath: string,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<readonly string[]> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.verifyDatabaseFilesRemoved !== "function") {
    return [];
  }
  return nativeMod.verifyDatabaseFilesRemoved(dbNameOrPath);
}

export async function clearOfflineShellWebViewStorage(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
  options?: { readonly throwOnFailure?: boolean | undefined },
): Promise<boolean> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.clearWebViewStorage !== "function") {
    return false;
  }
  try {
    const result = await nativeMod.clearWebViewStorage();
    if (result === false) {
      if (options?.throwOnFailure) {
        throw new Error("WebView storage cleanup returned false");
      }
      return false;
    }
    return true;
  } catch (error) {
    if (options?.throwOnFailure) {
      throw error instanceof Error ? error : new Error(String(error));
    }
    // Best-effort WebView storage cleanup when caller did not request strict failure propagation.
    return false;
  }
}

export async function performNativeHttpRequest(
  input: NativeHttpRequestInput,
): Promise<NativeHttpResponseResult | null> {
  const nativeMod = await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.performHttpRequest !== "function") {
    return null;
  }
  return nativeMod.performHttpRequest(input);
}
