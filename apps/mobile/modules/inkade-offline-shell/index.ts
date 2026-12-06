import { safeDecodeUriComponent } from "@inkade/core";

export const OFFLINE_SHELL_IOS_ORIGIN = "inkade-app://localhost" as const;
export const OFFLINE_SHELL_ANDROID_ORIGIN = "https://appassets.androidplatform.net" as const;

export const ALLOWED_OFFLINE_SCHEME_METHODS = ["GET", "HEAD"] as const;

const ATTACHMENT_DOWNLOAD_PATH_PATTERN = /^\/api\/v1\/attachments\/[A-Za-z0-9_-]+\/download$/;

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

interface InkadeOfflineShellNativeModule {
  hasBundledWebDist(): Promise<boolean>;
  configure(config: InkadeOfflineShellNativeConfig): Promise<void>;
  performHttpRequest(input: NativeHttpRequestInput): Promise<NativeHttpResponseResult>;
}

let cachedNativeModule: InkadeOfflineShellNativeModule | null | undefined;

async function resolveNativeModule(): Promise<InkadeOfflineShellNativeModule | null> {
  if (cachedNativeModule !== undefined) {
    return cachedNativeModule;
  }
  try {
    const expo = await import("expo");
    cachedNativeModule = expo.requireOptionalNativeModule<InkadeOfflineShellNativeModule>(
      "InkadeOfflineShellModule",
    );
  } catch {
    // Non-native test runtimes (Bun/Node) do not mount Expo native modules or Metro transforms.
    cachedNativeModule = null;
  }
  return cachedNativeModule ?? null;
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
): Promise<void> {
  const nativeMod = await resolveNativeModule();
  if (!nativeMod || typeof nativeMod.configure !== "function") {
    return;
  }
  await nativeMod.configure(config);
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
