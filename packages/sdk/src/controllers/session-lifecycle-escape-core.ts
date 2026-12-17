import type {
  PlatformSessionAdapter,
  SessionIdentity,
} from "./session-lifecycle-types.ts";

export class SessionExitExportError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "SessionExitExportError";
  }
}

export interface CollectInspectionOptions {
  readonly flushDrafts?: boolean | undefined;
  readonly namespacesOverride?: readonly string[] | undefined;
  readonly includeSupplemental?: boolean | undefined;
  readonly syncError?: string | undefined;
}

export function formatLifecycleError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function nowIsoFrom(adapter: PlatformSessionAdapter): string {
  const ms = adapter.now ? adapter.now() : Date.now();
  return new Date(ms).toISOString();
}

export function isSameIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.endpoint === b.endpoint && a.accountId === b.accountId && a.sessionId === b.sessionId;
}

export function isExactSameIdentityState(a: SessionIdentity | null, b: SessionIdentity | null): boolean {
  if (a === null || b === null) return a === b;
  return isSameIdentity(a, b) && a.workspaceId === b.workspaceId && a.ownerKey === b.ownerKey;
}

export function matchesAuthIdentity(
  current: SessionIdentity | null,
  incoming: Partial<Pick<SessionIdentity, "endpoint" | "accountId" | "sessionId">> | undefined,
  requireAllFields: boolean,
): "match" | "no_active_session" | "identity_mismatch" {
  if (!current) return "no_active_session";
  if (requireAllFields) {
    if (!incoming || !incoming.endpoint || !incoming.accountId || !incoming.sessionId) {
      return "identity_mismatch";
    }
    const exact =
      incoming.endpoint === current.endpoint &&
      incoming.accountId === current.accountId &&
      incoming.sessionId === current.sessionId;
    return exact ? "match" : "identity_mismatch";
  }
  if (!incoming) return "match";
  if (incoming.endpoint !== undefined && incoming.endpoint !== current.endpoint) return "identity_mismatch";
  if (incoming.accountId !== undefined && incoming.accountId !== current.accountId) return "identity_mismatch";
  if (incoming.sessionId !== undefined && incoming.sessionId !== current.sessionId) return "identity_mismatch";
  return "match";
}

export async function runWithBoundedTimeout(
  task: () => Promise<void>,
  timeoutMs: number,
): Promise<{ readonly timedOut: boolean; readonly error?: string | undefined }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const runPromise = Promise.resolve()
    .then(task)
    .then(
      () => {
        settled = true;
        return { timedOut: false as const };
      },
      (error: unknown) => {
        settled = true;
        return { timedOut: false as const, error: formatLifecycleError(error) };
      },
    );
  const timeoutPromise = new Promise<{ readonly timedOut: true }>((resolve) => {
    timer = setTimeout(() => {
      if (!settled) resolve({ timedOut: true });
    }, timeoutMs);
  });
  try {
    return await Promise.race([runPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
