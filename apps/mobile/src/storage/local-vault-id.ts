/**
 * Isolated identity, SQLite filename, and sidecar directory conventions for
 * mobile standalone local vaults (Stage 4 · K08).
 *
 * Format is strictly disjoint from remote 24-hex / legacy 32-hex sync namespaces:
 *   `local_vault_<26-char lowercase Crockford Base32 ULID>` (38 chars total).
 */

export type LocalVaultId = string & { readonly __brand: "LocalVaultId" };

const LOCAL_VAULT_ID_PREFIX = "local_vault_" as const;
const LOCAL_VAULT_MIGRATION_DB_PREFIX = "inkade-local-vault-migration-" as const;
const LOCAL_VAULT_SIDECAR_ROOT = "inkade-local-vaults" as const;
const LOCAL_VAULT_BLOB_REF_PREFIX = "local-fs:" as const;

const LOCAL_VAULT_ID_RE = /^local_vault_[0-9a-hjkmnp-tv-z]{26}$/;
const LOCAL_VAULT_SYNC_DB_RE = /^inkade-sync-local_vault_[0-9a-hjkmnp-tv-z]{26}\.db$/;
const LOCAL_VAULT_MIGRATION_DB_RE =
  /^inkade-local-vault-migration-local_vault_[0-9a-hjkmnp-tv-z]{26}\.db$/;
const LOCAL_VAULT_BLOB_REF_RE =
  /^local-fs:inkade-local-vaults\/(local_vault_[0-9a-hjkmnp-tv-z]{26})\/attachments\/([0-9a-f]{64})$/;

const CROCKFORD_LOWER = "0123456789abcdefghjkmnpqrstvwxyz";
const ULID_TIME_LEN = 10;
const ULID_RANDOM_LEN = 16;

let lastUlidTimestampMs = -1;
const lastUlidRandomBytes = new Uint8Array(ULID_RANDOM_LEN);
let fallbackSeedState = 0x9e3779b9;
let fallbackInvocationCounter = 0;

/**
 * Generates 16 5-bit Crockford Base32 values using a single 80-bit `getRandomValues` call
 * when WebCrypto is available (Hermes polyfill entropy requires real-device verification).
 */
function fillRandomUlidChars(): void {
  const cryptoObj = (
    globalThis as {
      readonly crypto?: { readonly getRandomValues?: (array: Uint8Array) => Uint8Array };
    }
  ).crypto;
  const raw = new Uint8Array(10);
  if (typeof cryptoObj?.getRandomValues === "function") {
    cryptoObj.getRandomValues(raw);
  } else {
    fallbackInvocationCounter += 1;
    const perfNow =
      typeof globalThis.performance?.now === "function"
        ? Math.floor(globalThis.performance.now() * 1000)
        : 0;
    const timeLow = Date.now() & 0xffffffff;
    fallbackSeedState ^= timeLow ^ perfNow ^ (fallbackInvocationCounter * 0x9e3779b1);
    for (let i = 0; i < raw.length; i += 1) {
      fallbackSeedState ^= fallbackSeedState << 13;
      fallbackSeedState ^= fallbackSeedState >>> 17;
      fallbackSeedState ^= fallbackSeedState << 5;
      raw[i] = (fallbackSeedState >>> 0) & 0xff;
    }
  }
  let bitBuffer = 0;
  let bitsAvailable = 0;
  let outIdx = 0;
  for (let i = 0; i < raw.length && outIdx < ULID_RANDOM_LEN; i += 1) {
    bitBuffer = (bitBuffer << 8) | (raw[i] ?? 0);
    bitsAvailable += 8;
    while (bitsAvailable >= 5 && outIdx < ULID_RANDOM_LEN) {
      bitsAvailable -= 5;
      lastUlidRandomBytes[outIdx] = (bitBuffer >>> bitsAvailable) & 31;
      outIdx += 1;
    }
  }
}

function encodeUlidTime(timeMs: number): string {
  let remaining = Math.max(0, Math.floor(timeMs));
  const chars = new Array<string>(ULID_TIME_LEN);
  for (let i = ULID_TIME_LEN - 1; i >= 0; i -= 1) {
    chars[i] = CROCKFORD_LOWER[remaining % 32] ?? "0";
    remaining = Math.floor(remaining / 32);
  }
  return chars.join("");
}

function incrementRandomUlidChars(): boolean {
  for (let i = ULID_RANDOM_LEN - 1; i >= 0; i -= 1) {
    const next = (lastUlidRandomBytes[i] ?? 0) + 1;
    if (next < 32) {
      lastUlidRandomBytes[i] = next;
      return true;
    }
    lastUlidRandomBytes[i] = 0;
  }
  return false;
}

/**
 * Generates a fresh lowercase monotonic `LocalVaultId` safe for Hermes runtimes
 * with or without `crypto.getRandomValues` (real-device Hermes WebCrypto pending QA).
 * Never regresses when the system clock rolls backwards.
 */
export function createLocalVaultId(seedTimeMs: number = Date.now()): LocalVaultId {
  const now = Math.max(0, Math.floor(seedTimeMs));
  let timeMs = now;
  if (timeMs <= lastUlidTimestampMs) {
    timeMs = lastUlidTimestampMs;
    if (!incrementRandomUlidChars()) {
      timeMs += 1;
      lastUlidTimestampMs = timeMs;
      fillRandomUlidChars();
    }
  } else {
    lastUlidTimestampMs = timeMs;
    fillRandomUlidChars();
  }
  let randomPart = "";
  for (let i = 0; i < ULID_RANDOM_LEN; i += 1) {
    randomPart += CROCKFORD_LOWER[lastUlidRandomBytes[i] ?? 0] ?? "0";
  }
  return `${LOCAL_VAULT_ID_PREFIX}${encodeUlidTime(timeMs)}${randomPart}` as LocalVaultId;
}

export function isLocalVaultId(value: unknown): value is LocalVaultId {
  return typeof value === "string" && LOCAL_VAULT_ID_RE.test(value);
}

/**
 * Returns `true` for both standalone local vault SQLite databases and their
 * companion first-bind migration SQLite databases so remote sync scanners and
 * sign-out purges never touch them.
 */
export function isLocalVaultDbName(dbName: string): boolean {
  const normalized = dbName.trim();
  const baseName = normalized.split(/[\\/]/).pop() ?? normalized;
  return LOCAL_VAULT_SYNC_DB_RE.test(baseName) || LOCAL_VAULT_MIGRATION_DB_RE.test(baseName);
}

function assertValidLocalVaultId(vaultId: LocalVaultId): void {
  if (!isLocalVaultId(vaultId)) {
    throw new Error(`Invalid LocalVaultId: "${String(vaultId)}"`);
  }
}

export function resolveLocalVaultDbName(vaultId: LocalVaultId): string {
  assertValidLocalVaultId(vaultId);
  return `inkade-sync-${vaultId}.db`;
}

export function resolveLocalVaultMigrationDbName(vaultId: LocalVaultId): string {
  assertValidLocalVaultId(vaultId);
  return `${LOCAL_VAULT_MIGRATION_DB_PREFIX}${vaultId}.db`;
}

export interface LocalVaultPaths {
  readonly rootDir: string;
  readonly attachmentsDir: string;
  readonly tmpDir: string;
  readonly backupsDir: string;
}

/**
 * Returns relative directory paths under `Paths.document` for one local vault's
 * sidecar attachments, write-ahead staging files, and pre-migration backup ZIPs.
 */
export function resolveLocalVaultPaths(vaultId: LocalVaultId): LocalVaultPaths {
  assertValidLocalVaultId(vaultId);
  const rootDir = `${LOCAL_VAULT_SIDECAR_ROOT}/${vaultId}`;
  return {
    rootDir,
    attachmentsDir: `${rootDir}/attachments`,
    tmpDir: `${rootDir}/tmp`,
    backupsDir: `${rootDir}/backups`,
  };
}

export function formatLocalVaultBlobStorageRef(vaultId: LocalVaultId, sha256: string): string {
  assertValidLocalVaultId(vaultId);
  const normalizedSha = sha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedSha)) {
    throw new Error(`Invalid blob sha256: "${sha256}"`);
  }
  return `${LOCAL_VAULT_BLOB_REF_PREFIX}${LOCAL_VAULT_SIDECAR_ROOT}/${vaultId}/attachments/${normalizedSha}`;
}

export function parseLocalVaultBlobStorageRef(
  ref: string | null | undefined,
): { readonly vaultId: LocalVaultId; readonly sha256: string; readonly relativePath: string } | null {
  if (typeof ref !== "string") return null;
  const match = LOCAL_VAULT_BLOB_REF_RE.exec(ref.trim());
  if (!match) return null;
  const vaultId = match[1];
  const sha256 = match[2];
  if (!isLocalVaultId(vaultId) || !sha256) return null;
  return {
    vaultId,
    sha256,
    relativePath: `${LOCAL_VAULT_SIDECAR_ROOT}/${vaultId}/attachments/${sha256}`,
  };
}
