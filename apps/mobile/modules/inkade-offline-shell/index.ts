import { ignoreExpectedError, safeDecodeUriComponent } from "@inkade/core";
import { toByteArray } from "base64-js";

export const OFFLINE_SHELL_IOS_ORIGIN = "inkade-app://localhost" as const;
export const OFFLINE_SHELL_ANDROID_ORIGIN = "https://appassets.androidplatform.net" as const;

export const ALLOWED_OFFLINE_SCHEME_METHODS = ["GET", "HEAD"] as const;
export const MAX_SECURE_RANDOM_BYTES = 65_536 as const;

const ATTACHMENT_DOWNLOAD_PATH_PATTERN = /^\/api\/v1\/attachments\/[A-Za-z0-9_-]+\/download$/;
const VALID_BASE64_RE = /^(?:[A-Za-z0-9+/_-]{4})*(?:[A-Za-z0-9+/_-]{2}==|[A-Za-z0-9+/_-]{3}=|[A-Za-z0-9+/_-]{4})$/;

/**
 * RFC 4648 base64 decoder backed by `base64-js` with strict character & padding validation
 * (Hermes-safe; zero `Buffer` or `atob` dependency).
 */
export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0 || !VALID_BASE64_RE.test(clean)) {
    throw new Error("Invalid base64 string");
  }
  return toByteArray(clean);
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
  getActivityLineage?(): Promise<string | null>;
  hasBundledWebDist(): Promise<boolean>;
  configure(config: InkadeOfflineShellNativeConfig): Promise<void>;
  releaseSqliteDbPath?(): Promise<void>;
  verifyDatabaseFilesRemoved?(dbNameOrPath: string): Promise<readonly string[]>;
  clearWebViewStorage?(): Promise<boolean | void>;
  performHttpRequest?(input: NativeHttpRequestInput): Promise<NativeHttpResponseResult>;
  readStagedShareIntent?(handle: string): Promise<string | null>;
  readStagedShareAttachmentBase64?(handle: string, name: string): Promise<string | null>;
  consumeStagedShareIntent?(handle: string): Promise<boolean>;
  purgeStagedShareIntents?(): Promise<number>;
  writeWidgetSnapshot?(snapshotJson: string): Promise<boolean>;
  clearWidgetSnapshot?(): Promise<boolean>;
  reloadWidgets?(): Promise<boolean>;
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
    // intentional-fallback: non-Expo runtime has no synchronous native bridge.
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
    // intentional-fallback: non-native test runtimes do not mount Expo native modules.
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

export async function getAndroidActivityLineage(): Promise<string | null> {
  const host = await resolveNativeModule();
  return host?.getActivityLineage?.() ?? null;
}

export async function hasBundledWebDist(): Promise<boolean> {
  const nativeMod = await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.hasBundledWebDist !== "function") {
    return false;
  }
  try {
    return await nativeMod.hasBundledWebDist();
  } catch {
    // intentional-fallback: graceful fallback to remote shell if bundled asset inspection fails.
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

export type NativeBridgeFailureKind =
  | "native_unavailable"
  | "permission_denied"
  | "storage_full"
  | "io_error";

export class NativeBridgeError extends Error {
  readonly kind: NativeBridgeFailureKind;
  readonly operation: string;

  constructor(
    operation: string,
    kind: NativeBridgeFailureKind,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "NativeBridgeError";
    this.operation = operation;
    this.kind = kind;
  }
}

export function classifyNativeBridgeError(err: unknown): NativeBridgeFailureKind {
  if (err instanceof NativeBridgeError) {
    return err.kind;
  }
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.name, err.message);
  } else if (typeof err === "string") {
    parts.push(err);
  }
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string") {
    parts.push(err.code);
  }
  const lower = parts.join(" ").toLowerCase();
  if (
    /not implemented|not linked|unimplemented|unavailable|unsupported|method\b.*not found|no such method|missing native module/.test(
      lower,
    )
  ) {
    return "native_unavailable";
  }
  if (/permission|eacces|eperm|securityexception|denied|not permitted/.test(lower)) {
    return "permission_denied";
  }
  if (/enospc|no space|disk full|quota|out of space|storage full/.test(lower)) {
    return "storage_full";
  }
  return "io_error";
}

async function runClassifiedNativeCall<T>(params: {
  readonly operation: string;
  readonly fn: () => Promise<T>;
  readonly fallbackValue: T;
}): Promise<T> {
  try {
    return await params.fn();
  } catch (err) {
    const kind = classifyNativeBridgeError(err);
    if (kind === "native_unavailable") {
      ignoreExpectedError(err, "unsupported_platform");
      return params.fallbackValue;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new NativeBridgeError(
      params.operation,
      kind,
      `${params.operation} failed (${kind}): ${detail}`,
      { cause: err },
    );
  }
}

const SAFE_SHARE_HANDLE_RE = /^[A-Za-z0-9_-]{8,64}$/;

export async function readStagedShareIntentNative(
  handle: string,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<string | null> {
  if (!SAFE_SHARE_HANDLE_RE.test(handle)) {
    return null;
  }
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.readStagedShareIntent !== "function") {
    return null;
  }
  const readFn = nativeMod.readStagedShareIntent.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "readStagedShareIntent",
    fallbackValue: null,
    fn: async () => {
      const raw = await readFn(handle);
      return typeof raw === "string" && raw.length > 0 ? raw : null;
    },
  });
}

const SAFE_ATTACHMENT_BASENAME_RE = /^[A-Za-z0-9._-]{1,255}$/;

export async function readStagedShareAttachmentBase64Native(
  handle: string,
  name: string,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<string | null> {
  if (
    !SAFE_SHARE_HANDLE_RE.test(handle) ||
    !SAFE_ATTACHMENT_BASENAME_RE.test(name) ||
    name.includes("..")
  ) {
    return null;
  }
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.readStagedShareAttachmentBase64 !== "function") {
    return null;
  }
  const readAttachmentFn = nativeMod.readStagedShareAttachmentBase64.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "readStagedShareAttachmentBase64",
    fallbackValue: null,
    fn: async () => {
      const raw = await readAttachmentFn(handle, name);
      return typeof raw === "string" && raw.length > 0 ? raw : null;
    },
  });
}

export async function consumeStagedShareIntentNative(
  handle: string,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<boolean | null> {
  if (!SAFE_SHARE_HANDLE_RE.test(handle)) {
    return false;
  }
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.consumeStagedShareIntent !== "function") {
    return null;
  }
  const consumeFn = nativeMod.consumeStagedShareIntent.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "consumeStagedShareIntent",
    fallbackValue: null,
    fn: async () => (await consumeFn(handle)) === true,
  });
}

export async function clearStagedShareIntentsNative(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<number> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.purgeStagedShareIntents !== "function") {
    return 0;
  }
  const purgeFn = nativeMod.purgeStagedShareIntents.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "purgeStagedShareIntents",
    fallbackValue: 0,
    fn: async () => {
      const count = await purgeFn();
      return typeof count === "number" && Number.isFinite(count) ? count : 0;
    },
  });
}

export async function writeWidgetSnapshotNative(
  snapshotJson: string,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<boolean> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.writeWidgetSnapshot !== "function") {
    return false;
  }
  const writeFn = nativeMod.writeWidgetSnapshot.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "writeWidgetSnapshot",
    fallbackValue: false,
    fn: async () => (await writeFn(snapshotJson)) === true,
  });
}

export async function clearWidgetSnapshotNative(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<boolean> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.clearWidgetSnapshot !== "function") {
    return false;
  }
  const clearFn = nativeMod.clearWidgetSnapshot.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "clearWidgetSnapshot",
    fallbackValue: false,
    fn: async () => (await clearFn()) === true,
  });
}

export async function reloadWidgetsNative(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<boolean> {
  const nativeMod =
    nativeModuleOverride !== undefined ? nativeModuleOverride : await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.reloadWidgets !== "function") {
    return false;
  }
  const reloadFn = nativeMod.reloadWidgets.bind(nativeMod);
  return runClassifiedNativeCall({
    operation: "reloadWidgets",
    fallbackValue: false,
    fn: async () => (await reloadFn()) === true,
  });
}
