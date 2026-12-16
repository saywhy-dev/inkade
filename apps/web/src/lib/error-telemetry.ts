export type ClientErrorKind =
  | "error"
  | "unhandledrejection"
  | "react-boundary"
  | "route-error"
  | "manual";

export interface ClientErrorRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly kind: ClientErrorKind;
  readonly name: string;
  readonly message: string;
  readonly stack?: string | undefined;
  readonly componentStack?: string | undefined;
  readonly route?: string | undefined;
}

export interface RecordClientErrorContext {
  readonly kind?: ClientErrorKind | undefined;
  readonly componentStack?: string | undefined;
  readonly route?: string | undefined;
}

const MAX_CLIENT_ERRORS = 50;
const MAX_FIELD_CHARS = 1_200;

const SENSITIVE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
  [/\bink_(?:emb_)?[A-Za-z0-9_-]{6,}\b/g, "[REDACTED_TOKEN]"],
  [
    /((?:authorization|cookie|set-cookie|x-inkade-sidecar-secret|x-api-key)\s*[:=]\s*)([^\r\n;,"'}\]]+)/gi,
    "$1[REDACTED]",
  ],
  [
    /([?&](?:token|access_token|embedTicket|ticket|secret|password|key|cookie)=)([^&#\s"']+)/gi,
    "$1[REDACTED]",
  ],
  [
    /("(?:token|accessToken|password|currentPassword|newPassword|secret|cookie|authorization)"\s*:\s*")([^"]*)(")/gi,
    "$1[REDACTED]$3",
  ],
];

const errorRingBuffer: ClientErrorRecord[] = [];
let nextErrorSeq = 1;
let installedUninstall: (() => void) | null = null;

export function redactSensitiveErrorText(raw: string): string {
  let sanitized = raw;
  for (const [pattern, replacement] of SENSITIVE_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized.length > MAX_FIELD_CHARS
    ? `${sanitized.slice(0, MAX_FIELD_CHARS)}…`
    : sanitized;
}

function resolveCurrentRoutePath(): string | undefined {
  if (typeof window === "undefined" || !window.location) return undefined;
  const pathname = window.location.pathname || "/";
  return redactSensitiveErrorText(pathname);
}

function normalizeErrorPayload(error: unknown): {
  readonly name: string;
  readonly message: string;
  readonly stack?: string | undefined;
} {
  if (error instanceof Error) {
    return {
      name: redactSensitiveErrorText(error.name || "Error"),
      message: redactSensitiveErrorText(error.message || "Unexpected error"),
      ...(error.stack ? { stack: redactSensitiveErrorText(error.stack) } : {}),
    };
  }
  if (typeof error === "string") {
    return { name: "Error", message: redactSensitiveErrorText(error) };
  }
  try {
    return { name: "Error", message: redactSensitiveErrorText(JSON.stringify(error)) };
  } catch {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return { name: "Error", message: redactSensitiveErrorText(String(error)) };
  }
}

export function recordClientError(
  error: unknown,
  context: RecordClientErrorContext = {},
): ClientErrorRecord {
  const normalized = normalizeErrorPayload(error);
  const route = context.route ? redactSensitiveErrorText(context.route) : resolveCurrentRoutePath();
  const componentStack = context.componentStack
    ? redactSensitiveErrorText(context.componentStack)
    : undefined;

  const entry: ClientErrorRecord = {
    id: `cerr_${nextErrorSeq++}`,
    timestamp: new Date().toISOString(),
    kind: context.kind ?? "manual",
    name: normalized.name,
    message: normalized.message,
    ...(normalized.stack ? { stack: normalized.stack } : {}),
    ...(componentStack ? { componentStack } : {}),
    ...(route ? { route } : {}),
  };

  if (errorRingBuffer.length >= MAX_CLIENT_ERRORS) {
    errorRingBuffer.shift();
  }
  errorRingBuffer.push(entry);
  return entry;
}

export function getRecentClientErrors(): readonly ClientErrorRecord[] {
  return [...errorRingBuffer];
}

export function clearClientErrors(): void {
  errorRingBuffer.length = 0;
}

export function installGlobalErrorTelemetry(): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  if (installedUninstall) {
    return installedUninstall;
  }

  const onWindowError = (event: ErrorEvent): void => {
    const rawError: unknown = event.error;
    const err: unknown = rawError ?? (event.message || "Uncaught window error");
    recordClientError(err, { kind: "error" });
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    recordClientError(event.reason ?? "Unhandled promise rejection", {
      kind: "unhandledrejection",
    });
  };

  window.addEventListener("error", onWindowError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);

  const uninstall = (): void => {
    window.removeEventListener("error", onWindowError);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
    if (installedUninstall === uninstall) {
      installedUninstall = null;
    }
  };
  installedUninstall = uninstall;
  return uninstall;
}
