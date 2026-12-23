import { ignoreExpectedError, isPlainRecord } from "@inkade/core";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, writeKvStringStrict } from "./kv.ts";
import { isLocalVaultId, type LocalVaultId } from "./local-vault-id.ts";

export type LocalVaultStatus = "active" | "migrated_snapshot" | "archived";

export interface LocalVaultRegistryEntry {
  readonly vaultId: LocalVaultId;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: LocalVaultStatus;
}

export interface LocalVaultRegistryRecord {
  readonly version: 1;
  readonly activeVaultId: LocalVaultId | null;
  readonly vaults: readonly LocalVaultRegistryEntry[];
}

export type PersistedSessionModeIntent = "local_only" | "remote";

export type FirstBindMigrationPhase =
  | "preflight"
  | "local_backup"
  | "upload_blobs"
  | "commit_entities"
  | "verify_readback"
  | "atomic_switch"
  | "completed"
  | "aborted"
  | "blocked_non_empty"
  | "blocked_auth"
  | "paused_retryable";

export interface FirstBindMigrationBindingTuple {
  readonly targetOrigin: string;
  readonly serverInstanceId: string | null;
  readonly workspaceId: string;
  readonly principalKey: string;
}

export interface FirstBindMigrationCheckpoint {
  readonly version: 1;
  readonly runId: string;
  readonly sourceVaultId: LocalVaultId;
  readonly phase: FirstBindMigrationPhase;
  readonly resumeFromPhase?: Exclude<
    FirstBindMigrationPhase,
    "completed" | "aborted" | "blocked_non_empty" | "blocked_auth" | "paused_retryable"
  > | undefined;
  readonly binding: FirstBindMigrationBindingTuple | null;
  readonly backupZipPath?: string | undefined;
  readonly backupSha256?: string | undefined;
  readonly nonEmptyDecision?: "switch_workspace" | "keep_local_only" | "login_without_upload" | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly updatedAt: string;
}

export type RegistryInspection<T> =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "corrupt"; readonly key: string; readonly detail: string; readonly raw: string };

const VALID_VAULT_STATUSES = new Set<LocalVaultStatus>(["active", "migrated_snapshot", "archived"]);
const VALID_MIGRATION_PHASES = new Set<FirstBindMigrationPhase>([
  "preflight",
  "local_backup",
  "upload_blobs",
  "commit_entities",
  "verify_readback",
  "atomic_switch",
  "completed",
  "aborted",
  "blocked_non_empty",
  "blocked_auth",
  "paused_retryable",
]);
const VALID_NON_EMPTY_DECISIONS = new Set<
  NonNullable<FirstBindMigrationCheckpoint["nonEmptyDecision"]>
>(["switch_workspace", "keep_local_only", "login_without_upload"]);
const VALID_SESSION_MODE_INTENTS = new Set<PersistedSessionModeIntent>(["local_only", "remote"]);
const VALID_RESUME_PHASES = new Set<
  Exclude<
    FirstBindMigrationPhase,
    "completed" | "aborted" | "blocked_non_empty" | "blocked_auth" | "paused_retryable"
  >
>([
  "preflight",
  "local_backup",
  "upload_blobs",
  "commit_entities",
  "verify_readback",
  "atomic_switch",
]);

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : null;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

function parseVaultEntry(item: unknown): LocalVaultRegistryEntry | null {
  if (!isPlainRecord(item)) return null;
  const vaultId = item["vaultId"];
  const createdAt = item["createdAt"];
  const updatedAt = item["updatedAt"];
  const status = item["status"];
  if (
    !isLocalVaultId(vaultId) ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string" ||
    typeof status !== "string" ||
    !VALID_VAULT_STATUSES.has(status as LocalVaultStatus)
  ) {
    return null;
  }
  return {
    vaultId,
    createdAt,
    updatedAt,
    status: status as LocalVaultStatus,
  };
}

export function readLocalVaultRegistry(
  readKey: (key: string) => string | null = readKvString,
): RegistryInspection<LocalVaultRegistryRecord> {
  const key = MOBILE_KV_KEYS.localVaultRegistry;
  const raw = readKey(key);
  if (raw === null || raw.trim().length === 0) {
    return { status: "missing" };
  }
  const obj = parseJsonObject(raw);
  if (!obj) {
    return { status: "corrupt", key, detail: "not_json_object", raw };
  }
  if (obj["version"] !== 1) {
    return { status: "corrupt", key, detail: "unsupported_version", raw };
  }
  const rawActive = obj["activeVaultId"];
  if (rawActive !== null && !isLocalVaultId(rawActive)) {
    return { status: "corrupt", key, detail: "invalid_active_vault_id", raw };
  }
  const rawVaults = obj["vaults"];
  if (!Array.isArray(rawVaults)) {
    return { status: "corrupt", key, detail: "vaults_not_array", raw };
  }
  const vaults: LocalVaultRegistryEntry[] = [];
  const seen = new Set<string>();
  for (const item of rawVaults) {
    const parsed = parseVaultEntry(item);
    if (!parsed || seen.has(parsed.vaultId)) {
      return { status: "corrupt", key, detail: "invalid_or_duplicate_vault_entry", raw };
    }
    seen.add(parsed.vaultId);
    vaults.push(parsed);
  }
  return {
    status: "ok",
    value: {
      version: 1,
      activeVaultId: rawActive,
      vaults,
    },
  };
}

function writeLocalVaultRegistry(
  record: LocalVaultRegistryRecord,
  writeKey: (key: string, value: string) => void = writeKvStringStrict,
  readKey: (key: string) => string | null = readKvString,
): void {
  const existing = readLocalVaultRegistry(readKey);
  if (existing.status === "corrupt") {
    throw new Error(
      `Refusing to overwrite corrupt local vault registry (${existing.detail})`,
    );
  }
  writeKey(MOBILE_KV_KEYS.localVaultRegistry, JSON.stringify(record));
}

export function registerLocalVault(
  vaultId: LocalVaultId,
  options?: {
    readonly setActive?: boolean | undefined;
    readonly nowIso?: string | undefined;
    readonly readKey?: ((key: string) => string | null) | undefined;
    readonly writeKey?: ((key: string, value: string) => void) | undefined;
  },
): LocalVaultRegistryRecord {
  const readKey = options?.readKey ?? readKvString;
  const writeKey = options?.writeKey ?? writeKvStringStrict;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const existing = readLocalVaultRegistry(readKey);
  if (existing.status === "corrupt") {
    throw new Error(
      `Refusing to mutate corrupt local vault registry (${existing.detail})`,
    );
  }
  const current: LocalVaultRegistryRecord =
    existing.status === "ok"
      ? existing.value
      : { version: 1, activeVaultId: null, vaults: [] };
  const found = current.vaults.find((v) => v.vaultId === vaultId);
  const vaults = found
    ? current.vaults.map((v) => (v.vaultId === vaultId ? { ...v, updatedAt: nowIso } : v))
    : [...current.vaults, { vaultId, createdAt: nowIso, updatedAt: nowIso, status: "active" as const }];
  const next: LocalVaultRegistryRecord = {
    version: 1,
    activeVaultId: options?.setActive === false ? current.activeVaultId : vaultId,
    vaults,
  };
  writeLocalVaultRegistry(next, writeKey, readKey);
  return next;
}

export function updateLocalVaultStatus(
  vaultId: LocalVaultId,
  status: LocalVaultStatus,
  options?: {
    readonly clearActiveIfMatches?: boolean | undefined;
    readonly nowIso?: string | undefined;
    readonly readKey?: ((key: string) => string | null) | undefined;
    readonly writeKey?: ((key: string, value: string) => void) | undefined;
  },
): LocalVaultRegistryRecord {
  const readKey = options?.readKey ?? readKvString;
  const writeKey = options?.writeKey ?? writeKvStringStrict;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const existing = readLocalVaultRegistry(readKey);
  if (existing.status !== "ok") {
    throw new Error(`Cannot update local vault "${vaultId}" status: registry is ${existing.status}`);
  }
  const hasEntry = existing.value.vaults.some((v) => v.vaultId === vaultId);
  if (!hasEntry) {
    throw new Error(`Local vault "${vaultId}" not found in registry`);
  }
  const activeVaultId =
    options?.clearActiveIfMatches && existing.value.activeVaultId === vaultId
      ? null
      : existing.value.activeVaultId;
  const next: LocalVaultRegistryRecord = {
    version: 1,
    activeVaultId,
    vaults: existing.value.vaults.map((v) =>
      v.vaultId === vaultId ? { ...v, status, updatedAt: nowIso } : v,
    ),
  };
  writeLocalVaultRegistry(next, writeKey, readKey);
  return next;
}

export function readActiveSessionModeIntent(
  readKey: (key: string) => string | null = readKvString,
): PersistedSessionModeIntent | null {
  const raw = readKey(MOBILE_KV_KEYS.activeSessionMode);
  if (raw === "local_only" || raw === "remote") {
    return raw;
  }
  return null;
}

export function writeActiveSessionModeIntent(
  mode: PersistedSessionModeIntent,
  writeKey: (key: string, value: string) => void = writeKvStringStrict,
): void {
  if (!VALID_SESSION_MODE_INTENTS.has(mode)) {
    throw new Error(`Invalid persisted session mode intent: "${String(mode)}"`);
  }
  writeKey(MOBILE_KV_KEYS.activeSessionMode, mode);
}

function parseBindingTuple(raw: unknown): FirstBindMigrationBindingTuple | null | "invalid" {
  if (raw === null || raw === undefined) return null;
  if (!isPlainRecord(raw)) return "invalid";
  const targetOrigin = raw["targetOrigin"];
  const serverInstanceId = raw["serverInstanceId"];
  const workspaceId = raw["workspaceId"];
  const principalKey = raw["principalKey"];
  if (
    typeof targetOrigin !== "string" ||
    (serverInstanceId !== null && typeof serverInstanceId !== "string") ||
    typeof workspaceId !== "string" ||
    typeof principalKey !== "string"
  ) {
    return "invalid";
  }
  return {
    targetOrigin,
    serverInstanceId: serverInstanceId ?? null,
    workspaceId,
    principalKey,
  };
}

export function readFirstBindMigrationCheckpoint(
  readKey: (key: string) => string | null = readKvString,
): RegistryInspection<FirstBindMigrationCheckpoint> {
  const key = MOBILE_KV_KEYS.firstBindMigrationState;
  const raw = readKey(key);
  if (raw === null || raw.trim().length === 0) {
    return { status: "missing" };
  }
  const obj = parseJsonObject(raw);
  if (!obj) {
    return { status: "corrupt", key, detail: "not_json_object", raw };
  }
  if (obj["version"] !== 1) {
    return { status: "corrupt", key, detail: "unsupported_version", raw };
  }
  const runId = obj["runId"];
  const sourceVaultId = obj["sourceVaultId"];
  const phase = obj["phase"];
  const updatedAt = obj["updatedAt"];
  if (
    typeof runId !== "string" ||
    !runId.trim() ||
    !isLocalVaultId(sourceVaultId) ||
    typeof phase !== "string" ||
    !VALID_MIGRATION_PHASES.has(phase as FirstBindMigrationPhase) ||
    typeof updatedAt !== "string"
  ) {
    return { status: "corrupt", key, detail: "invalid_checkpoint_fields", raw };
  }
  const binding = parseBindingTuple(obj["binding"]);
  if (binding === "invalid") {
    return { status: "corrupt", key, detail: "invalid_binding_tuple", raw };
  }
  const rawResume = obj["resumeFromPhase"];
  let resumeFromPhase: FirstBindMigrationCheckpoint["resumeFromPhase"];
  if (rawResume !== undefined && rawResume !== null) {
    if (
      typeof rawResume !== "string" ||
      !VALID_RESUME_PHASES.has(
        rawResume as Exclude<
          FirstBindMigrationPhase,
          "completed" | "aborted" | "blocked_non_empty" | "blocked_auth" | "paused_retryable"
        >,
      )
    ) {
      return { status: "corrupt", key, detail: "invalid_resume_from_phase", raw };
    }
    resumeFromPhase = rawResume as FirstBindMigrationCheckpoint["resumeFromPhase"];
  }
  const rawDecision = obj["nonEmptyDecision"];
  let nonEmptyDecision: FirstBindMigrationCheckpoint["nonEmptyDecision"];
  if (rawDecision !== undefined && rawDecision !== null) {
    if (
      typeof rawDecision !== "string" ||
      !VALID_NON_EMPTY_DECISIONS.has(
        rawDecision as NonNullable<FirstBindMigrationCheckpoint["nonEmptyDecision"]>,
      )
    ) {
      return { status: "corrupt", key, detail: "invalid_non_empty_decision", raw };
    }
    nonEmptyDecision = rawDecision as NonNullable<FirstBindMigrationCheckpoint["nonEmptyDecision"]>;
  }
  return {
    status: "ok",
    value: {
      version: 1,
      runId,
      sourceVaultId,
      phase: phase as FirstBindMigrationPhase,
      ...(resumeFromPhase ? { resumeFromPhase } : {}),
      binding,
      ...(typeof obj["backupZipPath"] === "string" ? { backupZipPath: obj["backupZipPath"] } : {}),
      ...(typeof obj["backupSha256"] === "string" ? { backupSha256: obj["backupSha256"] } : {}),
      ...(nonEmptyDecision ? { nonEmptyDecision } : {}),
      ...(typeof obj["errorCode"] === "string" ? { errorCode: obj["errorCode"] } : {}),
      ...(typeof obj["errorMessage"] === "string" ? { errorMessage: obj["errorMessage"] } : {}),
      updatedAt,
    },
  };
}

export function writeFirstBindMigrationCheckpoint(
  checkpoint: FirstBindMigrationCheckpoint,
  writeKey: (key: string, value: string) => void = writeKvStringStrict,
  readKey: (key: string) => string | null = readKvString,
): void {
  const existing = readFirstBindMigrationCheckpoint(readKey);
  if (existing.status === "corrupt") {
    throw new Error(
      `Refusing to overwrite corrupt first-bind migration checkpoint (${existing.detail})`,
    );
  }
  writeKey(MOBILE_KV_KEYS.firstBindMigrationState, JSON.stringify(checkpoint));
}

export function clearFirstBindMigrationCheckpoint(
  removeKey: (key: string) => void = removeKvKey,
): void {
  removeKey(MOBILE_KV_KEYS.firstBindMigrationState);
}
