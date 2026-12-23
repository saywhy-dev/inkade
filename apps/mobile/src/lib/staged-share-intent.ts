import { ignoreExpectedError, isPlainRecord, safeDecodeUriComponent } from "@inkade/core";
import {
  clearStagedShareIntentsNative,
  consumeStagedShareIntentNative,
  readStagedShareIntentNative,
  type InkadeOfflineShellNativeModule,
} from "../../modules/inkade-offline-shell/index.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { isStrictHttpUrl } from "./url.ts";

const SHARE_HANDLE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const SHARE_STAGING_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_STAGED_SHARE_TEXT_CHARS = 131_072;
const MAX_STAGED_SHARE_TITLE_CHARS = 512;
const CONSUMED_SHARE_HANDLES_KV_KEY = "inkade:mobile:consumed-share-handles.v1";
const MAX_CONSUMED_HANDLE_RECORDS = 128;
const MAX_CLOCK_SKEW_MS = 60_000;
const MAX_ATTACHMENT_NAME_CHARS = 255;

export interface StagedShareAttachment {
  readonly uri: string;
  readonly mimeType: string;
  readonly name?: string | undefined;
}

export interface StagedSharePayload {
  readonly handle: string;
  readonly text: string;
  readonly title: string;
  readonly url: string;
  readonly createdAt: number;
  readonly consumed: boolean;
  readonly attachment?: StagedShareAttachment | undefined;
}

export type ReadStagedShareResult =
  | { readonly status: "ready"; readonly payload: StagedSharePayload }
  | { readonly status: "already_consumed" }
  | { readonly status: "expired" }
  | { readonly status: "not_found" }
  | { readonly status: "invalid" };

interface ConsumedHandleEntry {
  readonly handle: string;
  readonly consumedAt: number;
}

const memoryConsumedHandles = new Map<string, number>();

export function isValidShareHandle(raw: unknown): raw is string {
  return typeof raw === "string" && SHARE_HANDLE_PATTERN.test(raw);
}

/**
 * Truncates a string to at most `maxChars` UTF-16 code units without splitting a surrogate pair.
 */
export function truncateUtf16Safe(raw: string, maxChars: number): string {
  const safeMax = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0;
  if (raw.length <= safeMax) return raw;
  let end = safeMax;
  if (end > 0) {
    const code = raw.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return raw.slice(0, end);
}

function readStringField(record: Readonly<Record<string, unknown>>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function parseConsumedHandleEntry(item: unknown, now: number): ConsumedHandleEntry | null {
  if (!isPlainRecord(item)) return null;
  const handle = item.handle;
  const consumedAt = item.consumedAt;
  if (!isValidShareHandle(handle)) return null;
  if (typeof consumedAt !== "number" || !Number.isFinite(consumedAt)) return null;
  if (consumedAt > now + MAX_CLOCK_SKEW_MS) return null;
  if (now - consumedAt > SHARE_STAGING_TTL_MS) return null;
  return { handle, consumedAt };
}

function readPersistedConsumedHandles(now: number): Map<string, number> {
  const result = new Map<string, number>();
  const raw = readKvString(CONSUMED_SHARE_HANDLES_KV_KEY);
  if (!raw) return result;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      removeKvKey(CONSUMED_SHARE_HANDLES_KV_KEY);
      return result;
    }
    for (const item of parsed) {
      const entry = parseConsumedHandleEntry(item, now);
      if (entry) result.set(entry.handle, entry.consumedAt);
    }
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    removeKvKey(CONSUMED_SHARE_HANDLES_KV_KEY);
  }
  return result;
}

function persistConsumedHandles(map: Map<string, number>): void {
  const sorted = [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_CONSUMED_HANDLE_RECORDS)
    .map(([handle, consumedAt]) => ({ handle, consumedAt }));
  writeKvString(CONSUMED_SHARE_HANDLES_KV_KEY, JSON.stringify(sorted));
}

function isHandleRecordedConsumed(handle: string, now: number): boolean {
  const memTs = memoryConsumedHandles.get(handle);
  if (memTs !== undefined) {
    if (now - memTs <= SHARE_STAGING_TTL_MS && memTs <= now + MAX_CLOCK_SKEW_MS) {
      return true;
    }
    memoryConsumedHandles.delete(handle);
  }
  const persisted = readPersistedConsumedHandles(now);
  const kvTs = persisted.get(handle);
  if (kvTs !== undefined) {
    memoryConsumedHandles.set(handle, kvTs);
    return true;
  }
  return false;
}

function recordHandleConsumed(handle: string, now: number): void {
  memoryConsumedHandles.set(handle, now);
  const persisted = readPersistedConsumedHandles(now);
  persisted.set(handle, now);
  persistConsumedHandles(persisted);
}

const OWN_ANDROID_PACKAGE_ID = "app.inkade.mobile";
const ANY_URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const CONTENT_URI_AUTHORITY_RE = /^content:\/\/([^/?#]+)/;

function isOwnPackageAuthority(authority: string): boolean {
  const lower = authority.toLowerCase();
  return lower === OWN_ANDROID_PACKAGE_ID || lower.startsWith(`${OWN_ANDROID_PACKAGE_ID}.`);
}

function isSafeContentAttachmentUri(uri: string): boolean {
  if (!uri.startsWith("content://")) return false;
  const authMatch = CONTENT_URI_AUTHORITY_RE.exec(uri);
  const rawAuthority = authMatch && authMatch[1] ? authMatch[1].trim() : "";
  if (!rawAuthority || isOwnPackageAuthority(rawAuthority)) return false;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "content:") return false;
    const hostname = parsed.hostname.trim();
    if (!hostname || isOwnPackageAuthority(hostname)) return false;
    return true;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return false;
  }
}

function hasForbiddenBasenameChars(value: string): boolean {
  return (
    value.includes("..") ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.includes(":")
  );
}

function isSafeStagedBasename(uri: string): boolean {
  if (!uri || ANY_URI_SCHEME_RE.test(uri)) return false;
  if (hasForbiddenBasenameChars(uri)) return false;
  let current = uri;
  for (let i = 0; i < 2; i += 1) {
    const decoded = safeDecodeUriComponent(current);
    if (decoded === null) return false;
    if (hasForbiddenBasenameChars(decoded) || ANY_URI_SCHEME_RE.test(decoded)) {
      return false;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return true;
}

function parseSafeStagedAttachment(raw: unknown): StagedShareAttachment | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const uri = readStringField(raw, "uri").trim();
  const mimeType = readStringField(raw, "mimeType").trim();
  if (!uri || !mimeType) return undefined;
  if (/[\0\r\n]/.test(uri) || /[\0\r\n]/.test(mimeType)) return undefined;
  const safeUri = uri.startsWith("content://")
    ? isSafeContentAttachmentUri(uri)
    : isSafeStagedBasename(uri);
  if (!safeUri) return undefined;
  const sanitizedName = readStringField(raw, "name")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const name = sanitizedName ? truncateUtf16Safe(sanitizedName, MAX_ATTACHMENT_NAME_CHARS) : undefined;
  return {
    uri,
    mimeType,
    ...(name ? { name } : {}),
  };
}

export function isShareHandleConsumed(handle: string, now: number = Date.now()): boolean {
  if (!isValidShareHandle(handle)) return false;
  return isHandleRecordedConsumed(handle, now);
}

/**
 * Strictly validates and normalizes a raw JSON payload produced by the native share staging area.
 * Returns `null` when malformed or mismatched with `expectedHandle`.
 */
export function parseStagedSharePayload(
  rawJson: string,
  expectedHandle?: string,
): StagedSharePayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
  if (!isPlainRecord(parsed)) {
    return null;
  }
  const handle = parsed.handle;
  if (!isValidShareHandle(handle)) return null;
  if (expectedHandle !== undefined && handle !== expectedHandle) return null;

  const createdAt = parsed.createdAt;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;

  const text = truncateUtf16Safe(readStringField(parsed, "text").trim(), MAX_STAGED_SHARE_TEXT_CHARS);
  const title = truncateUtf16Safe(readStringField(parsed, "title").trim(), MAX_STAGED_SHARE_TITLE_CHARS);
  const rawUrl = readStringField(parsed, "url").trim();
  const url = isStrictHttpUrl(rawUrl) ? rawUrl : "";
  const consumed = parsed.consumed === true;
  const attachment = parseSafeStagedAttachment(parsed.attachment);

  if (!text && !title && !url && !attachment) {
    return null;
  }

  return {
    handle,
    text,
    title,
    url,
    createdAt,
    consumed,
    ...(attachment ? { attachment } : {}),
  };
}

/**
 * Reads a staged share intent by handle WITHOUT deleting or consuming it, so backgrounding or
 * previewing does not lose the user's shared item before submission or explicit discard.
 */
export async function readStagedShareIntentForHandle(
  handle: string,
  options?: {
    readonly now?: number | undefined;
    readonly nativeModuleOverride?: InkadeOfflineShellNativeModule | null | undefined;
  },
): Promise<ReadStagedShareResult> {
  if (!isValidShareHandle(handle)) {
    return { status: "invalid" };
  }
  const now = options?.now ?? Date.now();
  if (isHandleRecordedConsumed(handle, now)) {
    return { status: "already_consumed" };
  }
  const rawJson = await readStagedShareIntentNative(handle, options?.nativeModuleOverride);
  if (rawJson === null) {
    return { status: "not_found" };
  }
  const payload = parseStagedSharePayload(rawJson, handle);
  if (!payload) {
    return { status: "invalid" };
  }
  if (payload.consumed) {
    recordHandleConsumed(handle, now);
    return { status: "already_consumed" };
  }
  if (payload.createdAt > now + MAX_CLOCK_SKEW_MS || now - payload.createdAt > SHARE_STAGING_TTL_MS) {
    return { status: "expired" };
  }
  return { status: "ready", payload };
}

/**
 * Atomically marks a staged share handle as consumed in memory, persistent KV, and native staging.
 * Returns `true` only on the first consumption claim; repeated cold/warm calls return `false`.
 */
export async function consumeStagedShareIntentOnce(
  handle: string,
  options?: {
    readonly now?: number | undefined;
    readonly nativeModuleOverride?: InkadeOfflineShellNativeModule | null | undefined;
  },
): Promise<boolean> {
  if (!isValidShareHandle(handle)) {
    return false;
  }
  const now = options?.now ?? Date.now();
  if (isHandleRecordedConsumed(handle, now)) {
    return false;
  }
  const nativeConsumed = await consumeStagedShareIntentNative(
    handle,
    options?.nativeModuleOverride,
  );
  if (nativeConsumed === false) {
    return false;
  }
  recordHandleConsumed(handle, now);
  return true;
}

/**
 * Invalidates all staged share intents and deduplication records on account switch,
 * workspace switch, sign-out, revocation, or local vault reset.
 */
export async function purgeStagedShareIntentsOnSessionChange(
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<number> {
  memoryConsumedHandles.clear();
  removeKvKey(CONSUMED_SHARE_HANDLES_KV_KEY);
  return clearStagedShareIntentsNative(nativeModuleOverride);
}
