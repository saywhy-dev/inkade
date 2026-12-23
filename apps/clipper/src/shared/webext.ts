import { ignoreExpectedError } from "@inkade/core/pure";

export interface WebExtTab {
  readonly id?: number | undefined;
  readonly windowId?: number | undefined;
  readonly url?: string | undefined;
  readonly title?: string | undefined;
}

export interface WebExtStorageArea {
  get(keys?: string | readonly string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove?(keys: string | readonly string[]): Promise<void>;
}

export interface WebExtStorageChange {
  readonly oldValue?: unknown;
  readonly newValue?: unknown;
}

export interface WebExtContextMenuInfo {
  readonly menuItemId: string | number;
  readonly selectionText?: string | undefined;
  readonly pageUrl?: string | undefined;
  readonly linkUrl?: string | undefined;
  readonly srcUrl?: string | undefined;
  readonly mediaType?: string | undefined;
}

export interface WebExtDnrRule {
  readonly id: number;
  readonly priority?: number | undefined;
  readonly action: {
    readonly type: "modifyHeaders";
    readonly requestHeaders: ReadonlyArray<{
      readonly header: string;
      readonly operation: "set" | "remove" | "append";
      readonly value?: string | undefined;
    }>;
  };
  readonly condition: {
    readonly urlFilter?: string | undefined;
    readonly requestDomains?: readonly string[] | undefined;
    readonly initiatorDomains?: readonly string[] | undefined;
    readonly tabIds?: readonly number[] | undefined;
    readonly resourceTypes?: readonly string[] | undefined;
  };
}

export interface WebExtApi {
  readonly runtime?: {
    readonly onMessage?: {
      addListener(
        listener: (
          message: unknown,
          sender: { readonly tab?: WebExtTab | undefined },
          sendResponse: (response?: unknown) => void,
        ) => boolean | Promise<unknown> | void,
      ): void;
      removeListener?(
        listener: (
          message: unknown,
          sender: { readonly tab?: WebExtTab | undefined },
          sendResponse: (response?: unknown) => void,
        ) => boolean | Promise<unknown> | void,
      ): void;
    } | undefined;
    readonly onInstalled?: {
      addListener(listener: () => void): void;
    } | undefined;
    readonly onStartup?: {
      addListener(listener: () => void): void;
    } | undefined;
    sendMessage?<T = unknown>(message: unknown): Promise<T>;
    openOptionsPage?(): Promise<void> | void;
    getURL?(path: string): string;
  } | undefined;
  readonly storage?: {
    readonly sync?: WebExtStorageArea | undefined;
    readonly local?: WebExtStorageArea | undefined;
    readonly session?: WebExtStorageArea | undefined;
    readonly onChanged?: {
      addListener(
        listener: (
          changes: Record<string, WebExtStorageChange>,
          areaName: string,
        ) => void,
      ): void;
      removeListener?(
        listener: (
          changes: Record<string, WebExtStorageChange>,
          areaName: string,
        ) => void,
      ): void;
    } | undefined;
  } | undefined;
  readonly tabs?: {
    query(queryInfo: {
      readonly active?: boolean;
      readonly currentWindow?: boolean;
    }): Promise<WebExtTab[]>;
    get?(tabId: number): Promise<WebExtTab>;
    sendMessage<T = unknown>(tabId: number, message: unknown): Promise<T>;
    create?(createProperties: { readonly url: string }): Promise<WebExtTab>;
    remove?(tabId: number): Promise<void>;
    readonly onActivated?: {
      addListener(listener: (info: { readonly tabId: number; readonly windowId: number }) => void): void;
      removeListener?(
        listener: (info: { readonly tabId: number; readonly windowId: number }) => void,
      ): void;
    } | undefined;
    readonly onUpdated?: {
      addListener(
        listener: (
          tabId: number,
          changeInfo: { readonly status?: string; readonly url?: string },
          tab: WebExtTab,
        ) => void,
      ): void;
      removeListener?(
        listener: (
          tabId: number,
          changeInfo: { readonly status?: string; readonly url?: string },
          tab: WebExtTab,
        ) => void,
      ): void;
    } | undefined;
    readonly onRemoved?: {
      addListener(listener: (tabId: number) => void): void;
      removeListener?(listener: (tabId: number) => void): void;
    } | undefined;
  } | undefined;
  readonly scripting?: {
    executeScript(injection: {
      readonly target: { readonly tabId: number };
      readonly files?: readonly string[] | undefined;
    }): Promise<unknown[]>;
  } | undefined;
  readonly contextMenus?: {
    removeAll?(callback?: () => void): Promise<void> | void;
    create(createProperties: {
      readonly id: string;
      readonly title: string;
      readonly contexts: readonly string[];
    }): void;
    readonly onClicked?: {
      addListener(listener: (info: WebExtContextMenuInfo, tab?: WebExtTab) => void): void;
    } | undefined;
  } | undefined;
  readonly commands?: {
    getAll?(): Promise<
      ReadonlyArray<{
        readonly name?: string | undefined;
        readonly description?: string | undefined;
        readonly shortcut?: string | undefined;
      }>
    >;
    readonly onCommand?: {
      addListener(listener: (command: string) => void): void;
    } | undefined;
  } | undefined;
  readonly action?: {
    setBadgeText(details: {
      readonly text: string;
      readonly tabId?: number | undefined;
    }): Promise<void> | void;
    setBadgeBackgroundColor(details: {
      readonly color: string;
      readonly tabId?: number | undefined;
    }): Promise<void> | void;
  } | undefined;
  readonly permissions?: {
    contains(permissions: {
      readonly origins?: readonly string[] | undefined;
      readonly permissions?: readonly string[] | undefined;
    }): Promise<boolean>;
    request(permissions: {
      readonly origins?: readonly string[] | undefined;
      readonly permissions?: readonly string[] | undefined;
    }): Promise<boolean>;
  } | undefined;
  readonly alarms?: {
    create(name: string, alarmInfo: { readonly when?: number; readonly delayInMinutes?: number }): Promise<void> | void;
    clear(name: string): Promise<boolean> | void;
    get?(name: string): Promise<{ readonly name: string; readonly scheduledTime?: number } | undefined> | undefined;
    readonly onAlarm?: {
      addListener(listener: (alarm: { readonly name: string }) => void): void;
      removeListener?(listener: (alarm: { readonly name: string }) => void): void;
    } | undefined;
  } | undefined;
  readonly declarativeNetRequest?: {
    getDynamicRules?(): Promise<WebExtDnrRule[]>;
    getSessionRules?(): Promise<WebExtDnrRule[]>;
    updateDynamicRules(options: {
      readonly removeRuleIds?: readonly number[] | undefined;
      readonly addRules?: readonly WebExtDnrRule[] | undefined;
    }): Promise<void>;
    updateSessionRules?(options: {
      readonly removeRuleIds?: readonly number[] | undefined;
      readonly addRules?: readonly WebExtDnrRule[] | undefined;
    }): Promise<void>;
  } | undefined;
  readonly sidePanel?: {
    open?(options: { readonly windowId?: number; readonly tabId?: number }): Promise<void>;
    setPanelBehavior?(options: { readonly openPanelOnActionClick?: boolean }): Promise<void>;
  } | undefined;
  readonly sidebarAction?: {
    open?(): Promise<void>;
  } | undefined;
}

export function getWebExt(): WebExtApi | null {
  const g = globalThis as unknown as {
    readonly browser?: WebExtApi | undefined;
    readonly chrome?: WebExtApi | undefined;
  };
  return g.browser ?? g.chrome ?? null;
}

export function isRestrictedTabUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return true;
  return !(rawUrl.startsWith("http://") || rawUrl.startsWith("https://"));
}

function formatOriginHostForMatchPattern(hostname: string): string {
  if (hostname.includes(":") && !hostname.startsWith("[")) {
    return `[${hostname}]`;
  }
  return hostname;
}

export function originPatternForUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = formatOriginHostForMatchPattern(parsed.hostname);
    if (!host) return null;
    return `${parsed.protocol}//${host}/*`;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

type PermissionApiFailureKind = "unsupported" | "invalid_pattern" | "denied";

function classifyPermissionApiFailure(err: unknown, _pattern: string): PermissionApiFailureKind {
  const message = err instanceof Error ? err.message : String(err);
  if (/not available|unsupported|not supported|is not a function|undefined|null/i.test(message)) {
    return "unsupported";
  }
  if (/invalid|match pattern|\bport\b|\bhost\b/i.test(message)) return "invalid_pattern";
  return "denied";
}

function logPermissionApiFailure(
  operation: "contains" | "request",
  pattern: string,
  err: unknown,
): PermissionApiFailureKind {
  const kind = classifyPermissionApiFailure(err, pattern);
  console.warn(
    `[Inkade Clipper] permissions.${operation} failed (${kind}) for ${pattern}:`,
    err,
  );
  return kind;
}

const MAX_CLIPPER_DETAIL_CHARS = 800;
const CLIPPER_STOP_MARKER =
  "(?!\\s+(?:Bearer\\s+\\[REDACTED\\]|\\[REDACTED_TOKEN\\]|\\[PATH\\]|\\[STACK_FRAME\\]))";

const CLIPPER_REDACTION_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
  [/\bink_(?:emb_)?[A-Za-z0-9_-]{6,}\b/g, "[REDACTED_TOKEN]"],
  [/((?:authorization|cookie|set-cookie|x-inkade-sidecar-secret|x-api-key)\s*[:=]\s*)([^\r\n;,"'}\]]+)/gi, "$1[REDACTED]"],
  [/([?&](?:token|access_token|embedTicket|ticket|secret|password|key|cookie)=)([^&#\s"']+)/gi, "$1[REDACTED]"],
  [/("(?:token|accessToken|password|currentPassword|newPassword|secret|cookie|authorization)"\s*:\s*")([^"]*)(")/gi, "$1[REDACTED]$3"],
  [/\/(?:Users|home|var|tmp|opt)\/[^\s):"'`,;]+/g, "[PATH]"],
  [/[A-Za-z]:\\[^\s):"'`,;]+/g, "[PATH]"],
  [/^([ \t]*)at\s+[^\r\n]+:\d+:\d+\)?[ \t]*$/gm, "$1at [STACK_FRAME]"],
  [new RegExp(`\\bSQLITE_[A-Z0-9_]+\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*`, "g"), "[SQL]"],
  [new RegExp(`\\b(?:SQLite|UNIQUE|FOREIGN KEY|NOT NULL|CHECK)\\s+constraint\\s+failed\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
  [new RegExp(`\\b(?:SELECT|DELETE)\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*\\bFROM\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
  [new RegExp(`\\bINSERT\\s+INTO\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
  [new RegExp(`\\bUPDATE\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*\\bSET\\b(?:${CLIPPER_STOP_MARKER}[^\\r\\n;])*`, "gi"), "[SQL]"],
];

export type ClipperErrorCode =
  | "UNKNOWN_WRITE_OUTCOME"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR"
  | "PROTOCOL_VERSION_MISMATCH"
  | "STORAGE_QUOTA_EXCEEDED"
  | "UNKNOWN";

export function redactClipperDetail(raw: string): string {
  let sanitized = raw.trim();
  for (const [pattern, replacement] of CLIPPER_REDACTION_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized.length > MAX_CLIPPER_DETAIL_CHARS
    ? `${sanitized.slice(0, MAX_CLIPPER_DETAIL_CHARS)}…`
    : sanitized;
}

function readClipperErrorSignals(err: unknown): {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly name?: string | undefined;
  readonly message: string;
} {
  if (typeof err === "string") {
    return { message: err.trim() };
  }
  if (!err || typeof err !== "object") {
    return { message: "" };
  }
  const record = err as {
    readonly status?: unknown;
    readonly code?: unknown;
    readonly name?: unknown;
    readonly message?: unknown;
  };
  return {
    status: typeof record.status === "number" ? record.status : undefined,
    code: typeof record.code === "string" ? record.code.trim().toUpperCase() : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
    message: typeof record.message === "string" ? record.message.trim() : "",
  };
}

const CLIPPER_FIELD_CODE_MAP: Readonly<Record<string, ClipperErrorCode>> = {
  PROTOCOL_VERSION_MISMATCH: "PROTOCOL_VERSION_MISMATCH",
  UNAUTHORIZED: "UNAUTHORIZED",
  SESSION_EXPIRED: "UNAUTHORIZED",
  TOKEN_REVOKED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  SCOPE_DENIED: "FORBIDDEN",
  HARD_DELETE_BLOCKED: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  SECTION_NOT_FOUND: "NOT_FOUND",
  BLOB_NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  VERSION_CONFLICT: "CONFLICT",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  INVALID_PARENT_CYCLE: "VALIDATION_ERROR",
  PAYLOAD_TOO_LARGE: "VALIDATION_ERROR",
  RATE_LIMITED: "RATE_LIMITED",
  INTERNAL_ERROR: "INTERNAL_ERROR",
  STORAGE_QUOTA_EXCEEDED: "STORAGE_QUOTA_EXCEEDED",
  QUOTA_EXCEEDED: "STORAGE_QUOTA_EXCEEDED",
};

const CLIPPER_STATUS_CODE_MAP: Readonly<Record<number, ClipperErrorCode>> = {
  0: "NETWORK_ERROR",
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  408: "TIMEOUT",
  409: "CONFLICT",
  412: "CONFLICT",
  413: "VALIDATION_ERROR",
  422: "VALIDATION_ERROR",
  429: "RATE_LIMITED",
  504: "TIMEOUT",
};

const CLIPPER_MESSAGE_CODE_PATTERNS: ReadonlyArray<readonly [RegExp, ClipperErrorCode]> = [
  [/protocol_version_mismatch|protocol version mismatch|legacy_outbox_mutations/i, "PROTOCOL_VERSION_MISMATCH"],
  [/quota\s*exceeded|storage_quota_exceeded|quotaexceeded/i, "STORAGE_QUOTA_EXCEEDED"],
  [/signal timed out|request timed out|gateway timeout|\b504\b|\b408\b|timed out|timeout|aborted/i, "TIMEOUT"],
  [/\b401\b|session[_\s]expired|token[_\s]revoked|unauthorized/i, "UNAUTHORIZED"],
  [/\b403\b|forbidden|scope[_\s]denied|access denied|permission denied/i, "FORBIDDEN"],
  [/\b404\b|not found/i, "NOT_FOUND"],
  [/\b409\b|\b412\b|version[_\s]conflict|conflict/i, "CONFLICT"],
  [/\b400\b|\b422\b|\b413\b|validation[_\s]error|payload[_\s]too[_\s]large/i, "VALIDATION_ERROR"],
  [/\b429\b|rate[_\s]limit|too many requests/i, "RATE_LIMITED"],
  [/\b50[023]\b|internal server error|bad gateway|service unavailable/i, "INTERNAL_ERROR"],
  [/failed to fetch|fetch failed|networkerror|econnrefused|enotfound|enetunreach|load failed|\b(?:network|device)\s+offline\b/i, "NETWORK_ERROR"],
];

function classifyClipperCodeByStatus(status: number | undefined): ClipperErrorCode | null {
  if (status === undefined) return null;
  if (Object.hasOwn(CLIPPER_STATUS_CODE_MAP, status)) {
    return CLIPPER_STATUS_CODE_MAP[status] ?? null;
  }
  return status >= 500 ? "INTERNAL_ERROR" : null;
}

function classifyClipperCodeByMessage(message: string): ClipperErrorCode {
  if (!message) return "UNKNOWN";
  for (const [pattern, mapped] of CLIPPER_MESSAGE_CODE_PATTERNS) {
    if (pattern.test(message)) return mapped;
  }
  return "UNKNOWN";
}

export function classifyClipperErrorCode(err: unknown): ClipperErrorCode {
  const { status, code, name, message } = readClipperErrorSignals(err);
  if (code && Object.hasOwn(CLIPPER_FIELD_CODE_MAP, code)) {
    return CLIPPER_FIELD_CODE_MAP[code] ?? "UNKNOWN";
  }
  if (name === "QuotaExceededError") return "STORAGE_QUOTA_EXCEEDED";
  if (name === "AbortError" || name === "TimeoutError") return "TIMEOUT";
  const byStatus = classifyClipperCodeByStatus(status);
  if (byStatus !== null) return byStatus;
  return classifyClipperCodeByMessage(message);
}

export function formatRedactedDiagnostic(err: unknown): string | undefined {
  const { status, code, name, message } = readClipperErrorSignals(err);
  const parts: string[] = [];
  if (status !== undefined) parts.push(`HTTP ${status}`);
  if (code) parts.push(code);
  if (message) parts.push(message);
  else if (name && name !== "Error") parts.push(name);
  const redacted = redactClipperDetail(parts.join(" · "));
  return redacted || undefined;
}

/**
 * Lean, zero-i18n error formatter shared with `content-loader.js`.
 * Never leaks raw `Error.message` or hardcoded English prose; returns a closed error code
 * or the caller-supplied localized fallback when unclassified.
 */
export function formatErrorMessage(err: unknown, fallback?: string): string {
  const code = classifyClipperErrorCode(err);
  if (code !== "UNKNOWN") {
    return code;
  }
  return fallback ?? "UNKNOWN";
}

export async function hasHostOriginPermission(rawUrl: string): Promise<boolean> {
  const ext = getWebExt();
  const pattern = originPatternForUrl(rawUrl);
  if (!pattern || !ext?.permissions?.contains) return true;
  try {
    return await ext.permissions.contains({ origins: [pattern] });
  } catch (err) {
    const kind = logPermissionApiFailure("contains", pattern, err);
    // An unsupported permission API must not permanently block the popup with a missing
    // permission warning; explicit rejection or an internal invalid pattern remains false.
    return kind === "unsupported";
  }
}

/**
 * Requests optional host origin permission for `rawUrl`.
 * Must be triggered directly inside a user gesture handler (click / keyboard command).
 */
export async function requestHostOriginPermission(rawUrl: string): Promise<boolean> {
  const ext = getWebExt();
  const pattern = originPatternForUrl(rawUrl);
  if (!pattern || !ext?.permissions?.request) return false;
  try {
    return await ext.permissions.request({ origins: [pattern] });
  } catch (err) {
    logPermissionApiFailure("request", pattern, err);
    return false;
  }
}

export async function openClipperSidePanel(tab?: WebExtTab): Promise<boolean> {
  const ext = getWebExt();
  if (!ext) return false;
  if (ext.sidePanel?.open) {
    try {
      await ext.sidePanel.open(
        tab?.windowId !== undefined
          ? { windowId: tab.windowId }
          : tab?.id !== undefined
            ? { tabId: tab.id }
            : {},
      );
      return true;
    } catch (err) {
      console.warn("[Inkade Clipper] sidePanel.open failed; falling back to sidebarAction:", err);
    }
  }
  if (ext.sidebarAction?.open) {
    try {
      await ext.sidebarAction.open();
      return true;
    } catch (err) {
      console.warn("[Inkade Clipper] sidebarAction.open failed:", err);
    }
  }
  return false;
}

/**
 * Resolves the target HTTP/HTTPS webpage tab for Popup or Side Panel views.
 * Handles direct panel context (`active: true, currentWindow: true`), optional `?tabId=` query param,
 * and fallback to the most recent HTTP/HTTPS tab when the extension UI itself is opened in a tab.
 */
export async function resolveTargetTab(preferredTabId?: number | null): Promise<WebExtTab | null> {
  const ext = getWebExt();
  if (!ext?.tabs) return null;

  let candidateId = preferredTabId ?? null;
  if (candidateId === null && typeof window !== "undefined" && window.location?.search) {
    const rawParam = new URLSearchParams(window.location.search).get("tabId");
    if (rawParam) {
      const parsed = Number.parseInt(rawParam, 10);
      if (Number.isInteger(parsed) && parsed > 0) {
        candidateId = parsed;
      }
    }
  }

  if (candidateId !== null && candidateId > 0 && ext.tabs.get) {
    try {
      const specific = await ext.tabs.get(candidateId);
      if (specific && !isRestrictedTabUrl(specific.url)) {
        return specific;
      }
    } catch {
      // fall through
    }
  }

  try {
    const activeTabs = await ext.tabs.query({ active: true, currentWindow: true });
    if (activeTabs[0] && !isRestrictedTabUrl(activeTabs[0].url)) {
      return activeTabs[0];
    }

    const windowTabs = await ext.tabs.query({ currentWindow: true });
    const inWindow = [...windowTabs].reverse().find((tab) => !isRestrictedTabUrl(tab.url));
    if (inWindow) return inWindow;

    const allTabs = await ext.tabs.query({});
    return [...allTabs].reverse().find((tab) => !isRestrictedTabUrl(tab.url)) ?? null;
  } catch (err) {
    console.warn("[Inkade Clipper] Failed to resolve target tab:", err);
    return null;
  }
}

/**
 * Sends a runtime message to `tabId`, injecting `scriptFile` on demand if no matching
 * listener responded (note: Chrome MV3 resolves `tabs.sendMessage` to `undefined` rather
 * than rejecting when another listener such as `content-loader.js` returns `false`).
 */
export async function sendMessageEnsuringScript<T = unknown>(
  tabId: number,
  scriptFile: string,
  message: unknown,
): Promise<T | null> {
  const ext = getWebExt();
  if (!ext?.tabs) return null;

  try {
    const res = await ext.tabs.sendMessage<T | undefined>(tabId, message);
    if (res !== undefined && res !== null) {
      return res;
    }
  } catch {
    // No listener replied; inject script below and retry once.
  }

  if (!ext.scripting) return null;
  try {
    await ext.scripting.executeScript({
      target: { tabId },
      files: [scriptFile],
    });
    const retry = await ext.tabs.sendMessage<T | undefined>(tabId, message);
    return retry ?? null;
  } catch (err) {
    console.warn(
      `[Inkade Clipper] Failed to inject ${scriptFile} or retry tab message:`,
      err,
    );
    return null;
  }
}
