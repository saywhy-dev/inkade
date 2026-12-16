import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const BETTER_AUTH_SCRYPT = {
  N: 16384,
  r: 16,
  p: 1,
  dkLen: 64,
  maxmem: 128 * 16384 * 16 * 2,
} as const;

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;

interface SqliteStatementLike {
  get(...params: readonly unknown[]): unknown;
  run(...params: readonly unknown[]): { readonly changes?: number | bigint | undefined };
}

interface OfflineSqliteHandle {
  exec(sql: string): void;
  get<T>(sql: string, ...params: readonly unknown[]): T | null;
  run(sql: string, ...params: readonly unknown[]): number;
  close(): void;
}

interface BunSqliteModuleLike {
  readonly Database: new (path: string) => {
    exec(sql: string): void;
    query(sql: string): SqliteStatementLike;
    close(): void;
  };
}

interface NodeSqliteModuleLike {
  readonly DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): SqliteStatementLike;
    close(): void;
  };
}

function deriveBetterAuthKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolveKey, rejectKey) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      BETTER_AUTH_SCRYPT.dkLen,
      {
        N: BETTER_AUTH_SCRYPT.N,
        r: BETTER_AUTH_SCRYPT.r,
        p: BETTER_AUTH_SCRYPT.p,
        maxmem: BETTER_AUTH_SCRYPT.maxmem,
      },
      (err, derivedKey) => {
        if (err) rejectKey(err);
        else resolveKey(derivedKey);
      },
    );
  });
}

/**
 * Hashes a credential password using the exact scrypt format verified by Better Auth 1.x.
 */
export async function hashBetterAuthPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await deriveBetterAuthKey(password, salt);
  return `${salt}:${key.toString("hex")}`;
}

export async function verifyBetterAuthPassword(hash: string, password: string): Promise<boolean> {
  const [salt, storedHex] = hash.split(":");
  if (!salt || !storedHex) return false;
  const derived = await deriveBetterAuthKey(password, salt);
  const stored = Buffer.from(storedHex, "hex");
  if (stored.length !== derived.length) return false;
  return timingSafeEqual(derived, stored);
}

async function openOfflineSqliteDb(dbPath: string): Promise<OfflineSqliteHandle> {
  if (typeof process.versions.bun === "string") {
    const bunSpecifier = ["bun", "sqlite"].join(":");
    const mod = (await import(bunSpecifier)) as BunSqliteModuleLike;
    const db = new mod.Database(dbPath);
    return {
      exec: (sql) => db.exec(sql),
      get: <T>(sql: string, ...params: readonly unknown[]) =>
        (db.query(sql).get(...params) as T | null | undefined) ?? null,
      run: (sql: string, ...params: readonly unknown[]) =>
        Number(db.query(sql).run(...params).changes ?? 0),
      close: () => db.close(),
    };
  }

  const nodeSpecifier = ["node", "sqlite"].join(":");
  const mod = (await import(nodeSpecifier)) as NodeSqliteModuleLike;
  const db = new mod.DatabaseSync(dbPath);
  return {
    exec: (sql) => db.exec(sql),
    get: <T>(sql: string, ...params: readonly unknown[]) =>
      (db.prepare(sql).get(...params) as T | null | undefined) ?? null,
    run: (sql: string, ...params: readonly unknown[]) =>
      Number(db.prepare(sql).run(...params).changes ?? 0),
    close: () => db.close(),
  };
}

export interface ResetOfflinePasswordOptions {
  readonly email: string;
  readonly password: string;
  readonly dbPath?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface ResetOfflinePasswordResult {
  readonly ok: true;
  readonly dbPath: string;
  readonly userId: string;
  readonly email: string;
  readonly accountCreated: boolean;
  readonly revokedSessions: number;
}

/**
 * Offline emergency password reset: updates the user's Better Auth credential password hash
 * directly in SQLite and deletes all active sessions to force re-authentication.
 */
export async function resetOfflinePassword(
  options: ResetOfflinePasswordOptions,
): Promise<ResetOfflinePasswordResult> {
  const email = options.email.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    throw new Error("A valid --email address is required");
  }
  const password = options.password;
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }

  const rawDbPath = options.dbPath?.trim() || options.env?.INKADE_DB_PATH?.trim() || "./data/inkade.db";
  const dbPath = resolve(rawDbPath);
  if (!existsSync(dbPath)) {
    throw new Error(`SQLite database not found at "${dbPath}"`);
  }

  const passwordHash = await hashBetterAuthPassword(password);
  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  const db = await openOfflineSqliteDb(dbPath);

  let inTx = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    inTx = true;
    const user = db.get<{ readonly id: string; readonly email: string }>(
      "SELECT id, email FROM users WHERE lower(email) = lower(?) LIMIT 1",
      email,
    );
    if (!user) {
      db.exec("ROLLBACK");
      inTx = false;
      throw new Error(`No user found with email "${email}"`);
    }

    const updatedRows = db.run(
      "UPDATE accounts SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential'",
      passwordHash,
      nowEpochSeconds,
      user.id,
    );

    let accountCreated = false;
    if (updatedRows === 0) {
      accountCreated = true;
      db.run(
        `INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
         VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
        randomBytes(16).toString("hex"),
        user.id,
        user.id,
        passwordHash,
        nowEpochSeconds,
        nowEpochSeconds,
      );
    }

    const revokedSessions = db.run("DELETE FROM sessions WHERE user_id = ?", user.id);
    db.exec("COMMIT");
    inTx = false;

    return {
      ok: true,
      dbPath,
      userId: user.id,
      email: user.email,
      accountCreated,
      revokedSessions,
    };
  } catch (err) {
    if (inTx) {
      try {
        db.exec("ROLLBACK");
      } catch (rollbackErr) {
        console.warn("SQLite rollback failed during offline password reset:", rollbackErr);
      }
    }
    throw err;
  } finally {
    db.close();
  }
}

export interface AuthCommandIo {
  readonly stdout: { write(chunk: string): unknown };
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export async function runAuthSubcommand(
  positionals: readonly string[],
  flags: Readonly<Record<string, string | boolean>>,
  io: AuthCommandIo,
): Promise<number> {
  const sub = positionals[0];
  if (sub !== "reset-password") {
    throw new Error(
      `Unknown auth subcommand "${sub ?? ""}". Expected: inkade auth reset-password --email <email> --password <newPassword> [--db <path>]`,
    );
  }
  const email =
    typeof flags.email === "string" && flags.email.trim() ? flags.email.trim() : undefined;
  const password = typeof flags.password === "string" ? flags.password : undefined;
  const dbPath = typeof flags.db === "string" && flags.db.trim() ? flags.db.trim() : undefined;
  if (!email) {
    throw new Error("Missing --email for `inkade auth reset-password`");
  }
  if (!password) {
    throw new Error("Missing --password for `inkade auth reset-password`");
  }
  const result = await resetOfflinePassword({
    email,
    password,
    dbPath,
    env: io.env,
  });
  const jsonOutput = flags.json === true || flags.json === "true";
  if (jsonOutput) {
    io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    io.stdout.write(
      `Password reset for ${result.email} (userId=${result.userId}, revokedSessions=${result.revokedSessions}).\n`,
    );
  }
  return 0;
}
