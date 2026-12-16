export type TauriInvokeFn = <T = unknown>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export type TauriListenFn = (
  event: string,
  handler: (event: { readonly payload: unknown }) => void,
) => Promise<() => void>;

/** Payload-level subscription used by `TauriRuntimeBridge.listen` (Tauri v2 unwraps `payload`). */
type TauriPayloadListenFn = (
  event: string,
  handler: (payload: unknown) => void,
) => Promise<() => void>;

export interface TauriRuntimeBridge {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen?(
    event: string,
    handler: (payload: unknown) => void,
  ): Promise<() => void> | (() => void);
}

export interface LocalSidecarStatus {
  readonly running: boolean;
  readonly url: string | null;
  readonly port: number | null;
  readonly pid: number | null;
  readonly secret: string | null;
  readonly dataDir: string | null;
  readonly serverInstanceId: string | null;
  readonly cloudSyncWarning: string | null;
}

export interface StartLocalSidecarInput {
  readonly dataDir?: string | undefined;
  readonly preferredPort?: number | undefined;
  readonly allowCloudSync?: boolean | undefined;
}

export interface CloudSyncCheckResult {
  readonly isCloudSynced: boolean;
  readonly provider: string | null;
  readonly resolvedPath: string;
}

const OFFLINE_SIDECAR_STATUS: LocalSidecarStatus = {
  running: false,
  url: null,
  port: null,
  pid: null,
  secret: null,
  dataDir: null,
  serverInstanceId: null,
  cloudSyncWarning: null,
};

function hasProp<K extends string>(target: unknown, key: K): target is Record<K, unknown> {
  return typeof target === "object" && target !== null && key in target;
}

function readProp(target: unknown, key: string): unknown {
  return hasProp(target, key) ? target[key] : undefined;
}

function isTauriInvokeFn(value: unknown): value is TauriInvokeFn {
  return typeof value === "function";
}

function isTauriListenFn(value: unknown): value is TauriListenFn {
  return typeof value === "function";
}

function isTauriTransformCallbackFn(
  value: unknown,
): value is (callback: (payload: unknown) => void) => number {
  return typeof value === "function";
}

function isTauriUnregisterCallbackFn(value: unknown): value is (id: number) => void {
  return typeof value === "function";
}

function asNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  throw new Error(`Invalid desktop IPC field "${field}": expected string or null.`);
}

function asNullableInteger(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  throw new Error(`Invalid desktop IPC field "${field}": expected integer or null.`);
}

function normalizeSidecarStatus(raw: unknown): LocalSidecarStatus {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid sidecar status returned by Tauri IPC.");
  }
  const record = raw as Record<string, unknown>;
  if (typeof record["running"] !== "boolean") {
    throw new Error('Invalid desktop IPC field "running": expected boolean.');
  }
  return {
    running: record["running"],
    url: asNullableString(record["url"], "url"),
    port: asNullableInteger(record["port"], "port"),
    pid: asNullableInteger(record["pid"], "pid"),
    secret: asNullableString(record["secret"], "secret"),
    dataDir: asNullableString(record["dataDir"], "dataDir"),
    serverInstanceId: asNullableString(record["serverInstanceId"], "serverInstanceId"),
    cloudSyncWarning: asNullableString(record["cloudSyncWarning"], "cloudSyncWarning"),
  };
}

function normalizeCloudSyncCheckResult(raw: unknown): CloudSyncCheckResult {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid cloud-sync check result returned by Tauri IPC.");
  }
  const record = raw as Record<string, unknown>;
  if (typeof record["isCloudSynced"] !== "boolean") {
    throw new Error('Invalid desktop IPC field "isCloudSynced": expected boolean.');
  }
  const resolvedPath = asNullableString(record["resolvedPath"], "resolvedPath");
  if (resolvedPath === null) {
    throw new Error('Invalid desktop IPC field "resolvedPath": expected string.');
  }
  return {
    isCloudSynced: record["isCloudSynced"],
    provider: asNullableString(record["provider"], "provider"),
    resolvedPath,
  };
}

/**
 * Builds a real Tauri v2 event listener from the always-injected `__TAURI_INTERNALS__` globals.
 *
 * `window.__TAURI__.event.listen` only exists when `withGlobalTauri` is enabled, while
 * `__TAURI_INTERNALS__` (`invoke` / `transformCallback` / `unregisterCallback`) exists in every
 * Tauri v2 webview. This mirrors `@tauri-apps/api` exactly: register the handler callback slot,
 * subscribe with `plugin:event|listen` for `{ kind: "Any" }` targets, and tear down with
 * `plugin:event|unlisten` plus the callback slot release so no listener leaks across navigation.
 */
function createInternalsEventListen(internals: unknown): TauriPayloadListenFn | null {
  const internalsInvoke = readProp(internals, "invoke");
  const transformCallback = readProp(internals, "transformCallback");
  if (!isTauriInvokeFn(internalsInvoke) || !isTauriTransformCallbackFn(transformCallback)) {
    return null;
  }
  const invokeFn = internalsInvoke;
  const unregisterCallback = readProp(internals, "unregisterCallback");

  return async (event, handler) => {
    const callbackId = transformCallback((eventData: unknown) => {
      // Tauri v2 hands every JS listener `{ event, id, payload }`.
      handler(hasProp(eventData, "payload") ? eventData["payload"] : eventData);
    });
    let eventId: number;
    try {
      eventId = await invokeFn<number>("plugin:event|listen", {
        event,
        target: { kind: "Any" },
        handler: callbackId,
      });
    } catch (error) {
      if (isTauriUnregisterCallbackFn(unregisterCallback)) unregisterCallback(callbackId);
      throw error;
    }

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      void invokeFn("plugin:event|unlisten", { event, eventId })
        .catch(() => undefined)
        .then(() => {
          const eventInternals = readProp(globalThis, "__TAURI_EVENT_PLUGIN_INTERNALS__");
          const unregisterListener = readProp(eventInternals, "unregisterListener");
          if (typeof unregisterListener === "function") {
            (unregisterListener as (eventName: string, id: number) => void)(event, eventId);
          }
          if (isTauriUnregisterCallbackFn(unregisterCallback)) unregisterCallback(callbackId);
        });
    };
  };
}

/**
 * Detects an active Tauri v2 webview bridge, returning `null` safely in plain browser or test contexts.
 */
export function detectTauriRuntime(): TauriRuntimeBridge | null {
  const tauriGlobal = readProp(globalThis, "__TAURI__");
  const internals = readProp(globalThis, "__TAURI_INTERNALS__");
  const coreInvoke = readProp(readProp(tauriGlobal, "core"), "invoke");
  const internalsInvoke = readProp(internals, "invoke");

  let resolvedInvoke: TauriInvokeFn | null = null;
  if (isTauriInvokeFn(coreInvoke)) {
    resolvedInvoke = coreInvoke;
  } else if (isTauriInvokeFn(internalsInvoke)) {
    resolvedInvoke = internalsInvoke;
  }
  if (!resolvedInvoke) {
    return null;
  }

  const rawListen = readProp(readProp(tauriGlobal, "event"), "listen");
  let resolvedListen: TauriPayloadListenFn | null = null;
  if (isTauriListenFn(rawListen)) {
    resolvedListen = (event: string, handler: (payload: unknown) => void) =>
      rawListen(event, (ev) => handler(ev.payload));
  } else {
    resolvedListen = createInternalsEventListen(internals);
  }

  return {
    invoke: <T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> =>
      resolvedInvoke<T>(command, args),
    ...(resolvedListen ? { listen: resolvedListen } : {}),
  };
}

/**
 * Resolves an explicit test/runtime Tauri bridge or falls back to `detectTauriRuntime()`.
 */
export function resolveTauriRuntimeBridge(
  bridge?: TauriRuntimeBridge | null,
): TauriRuntimeBridge | null {
  return bridge ?? detectTauriRuntime();
}

function requireSidecarBridge(
  bridge: TauriRuntimeBridge | null | undefined,
  command: string,
): TauriRuntimeBridge {
  const resolved = resolveTauriRuntimeBridge(bridge);
  if (!resolved) {
    throw new Error(`Tauri desktop runtime is unavailable for command "${command}".`);
  }
  return resolved;
}

/**
 * Queries the local Inkade desktop sidecar status from Tauri (`get_sidecar_status`).
 * Returns an offline status descriptor when running outside the Tauri shell.
 */
export async function getLocalSidecarStatus(
  bridge?: TauriRuntimeBridge | null,
): Promise<LocalSidecarStatus> {
  const resolved = resolveTauriRuntimeBridge(bridge);
  if (!resolved) {
    return { ...OFFLINE_SIDECAR_STATUS };
  }
  const raw = await resolved.invoke<unknown>("get_sidecar_status");
  return normalizeSidecarStatus(raw);
}

/**
 * Starts (or reuses) the local Inkade desktop sidecar via Tauri (`start_local_sidecar`).
 */
export async function startLocalSidecar(
  input: StartLocalSidecarInput = {},
  bridge?: TauriRuntimeBridge | null,
): Promise<LocalSidecarStatus> {
  const resolved = requireSidecarBridge(bridge, "start_local_sidecar");
  const args: Record<string, unknown> = {
    ...(input.dataDir !== undefined ? { dataDir: input.dataDir } : {}),
    ...(input.preferredPort !== undefined ? { preferredPort: input.preferredPort } : {}),
    ...(input.allowCloudSync !== undefined ? { allowCloudSync: input.allowCloudSync } : {}),
  };
  const raw = await resolved.invoke<unknown>("start_local_sidecar", args);
  return normalizeSidecarStatus(raw);
}

/**
 * Stops the running local Inkade desktop sidecar cleanly via Tauri (`stop_local_sidecar`).
 */
export async function stopLocalSidecar(
  bridge?: TauriRuntimeBridge | null,
): Promise<LocalSidecarStatus> {
  const resolved = requireSidecarBridge(bridge, "stop_local_sidecar");
  const raw = await resolved.invoke<unknown>("stop_local_sidecar");
  return normalizeSidecarStatus(raw);
}

/**
 * Checks whether a candidate local SQLite data directory lives inside a known cloud-synced folder.
 */
export async function checkDataDirCloudSync(
  dataDir: string,
  bridge?: TauriRuntimeBridge | null,
): Promise<CloudSyncCheckResult> {
  if (!dataDir.trim()) {
    throw new Error("dataDir must be a non-empty path.");
  }
  const resolved = requireSidecarBridge(bridge, "check_data_dir_cloud_sync");
  const raw = await resolved.invoke<unknown>("check_data_dir_cloud_sync", { dataDir });
  return normalizeCloudSyncCheckResult(raw);
}
