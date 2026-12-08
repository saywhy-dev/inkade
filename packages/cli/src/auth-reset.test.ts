import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hashBetterAuthPassword,
  parseCliArgs,
  resetOfflinePassword,
  runCli,
  verifyBetterAuthPassword,
} from "./index.ts";

const tempDirs: string[] = [];

function createTempAuthDb(): { readonly dir: string; readonly dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "inkade-cli-auth-reset-"));
  tempDirs.push(dir);
  const dbPath = join(dir, "inkade.db");
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      email_verified INTEGER NOT NULL DEFAULT 0,
      image TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY NOT NULL,
      expires_at INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY NOT NULL,
      account_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      password TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  const now = Math.floor(Date.now() / 1000);
  db.query(
    "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
  ).run("usr_alice", "Alice", "alice@example.com", now, now);
  db.query(
    "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
  ).run("usr_bob", "Bob", "bob@example.com", now, now);
  db.query(
    "INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
  ).run("acc_alice", "usr_alice", "usr_alice", "old_salt:old_hash", now, now);
  db.query(
    "INSERT INTO sessions (id, expires_at, token, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("ses_a1", now + 3600, "tok_a1", now, now, "usr_alice");
  db.query(
    "INSERT INTO sessions (id, expires_at, token, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("ses_a2", now + 3600, "tok_a2", now, now, "usr_alice");
  db.query(
    "INSERT INTO sessions (id, expires_at, token, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("ses_b1", now + 3600, "tok_b1", now, now, "usr_bob");
  db.close();
  return { dir, dbPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function expectErrorMessage(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toMatch(pattern);
}

describe("inkade auth reset-password CLI command", () => {
  test("hashes and verifies passwords in Better Auth scrypt format", async () => {
    const hashed = await hashBetterAuthPassword("NewSecret#2026!");
    expect(hashed).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await verifyBetterAuthPassword(hashed, "NewSecret#2026!")).toBe(true);
    expect(await verifyBetterAuthPassword(hashed, "WrongPassword#1")).toBe(false);
  });

  test("parseCliArgs parses auth reset-password flags cleanly", () => {
    expect(
      parseCliArgs([
        "auth",
        "reset-password",
        "--email",
        "alice@example.com",
        "--password",
        "StrongPass123!",
        "--db",
        "/tmp/inkade.db",
        "--json",
      ]),
    ).toEqual({
      command: "auth",
      positionals: ["reset-password"],
      flags: {
        email: "alice@example.com",
        password: "StrongPass123!",
        db: "/tmp/inkade.db",
        json: true,
      },
    });
  });

  test("updates credential password hash, clears only target user sessions, and never echoes password", async () => {
    const { dbPath } = createTempAuthDb();
    let stdoutText = "";
    const exitCode = await runCli(
      [
        "auth",
        "reset-password",
        "--email",
        "ALICE@example.com",
        "--password",
        "RecoveredPass!2026",
        "--db",
        dbPath,
        "--json",
      ],
      {
        stdout: {
          write: (chunk: string) => {
            stdoutText += chunk;
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(stdoutText).not.toContain("RecoveredPass!2026");
    const parsed = JSON.parse(stdoutText) as {
      readonly ok: boolean;
      readonly userId: string;
      readonly email: string;
      readonly accountCreated: boolean;
      readonly revokedSessions: number;
    };
    expect(parsed).toMatchObject({
      ok: true,
      userId: "usr_alice",
      email: "alice@example.com",
      accountCreated: false,
      revokedSessions: 2,
    });

    const db = new Database(dbPath);
    try {
      const account = db
        .query<{ readonly password: string }, [string]>(
          "SELECT password FROM accounts WHERE user_id = ? AND provider_id = 'credential'",
        )
        .get("usr_alice");
      expect(account).not.toBeNull();
      expect(await verifyBetterAuthPassword(account!.password, "RecoveredPass!2026")).toBe(true);

      const aliceSessions = db
        .query<{ readonly count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?",
        )
        .get("usr_alice");
      expect(aliceSessions?.count).toBe(0);

      // Bob's session MUST remain untouched
      const bobSessions = db
        .query<{ readonly count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?",
        )
        .get("usr_bob");
      expect(bobSessions?.count).toBe(1);
    } finally {
      db.close();
    }
  });

  test("creates a credential account row when user had none and rejects invalid inputs", async () => {
    const { dbPath } = createTempAuthDb();
    // Bob has no credential row initially
    const bobResult = await resetOfflinePassword({
      email: "bob@example.com",
      password: "BobNewPassword99!",
      dbPath,
    });
    expect(bobResult.accountCreated).toBe(true);
    expect(bobResult.revokedSessions).toBe(1);

    await expectErrorMessage(
      resetOfflinePassword({
        email: "missing@example.com",
        password: "ValidPassword123!",
        dbPath,
      }),
      /No user found/,
    );

    await expectErrorMessage(
      resetOfflinePassword({
        email: "alice@example.com",
        password: "short",
        dbPath,
      }),
      /at least 8 characters/,
    );

    await expectErrorMessage(
      resetOfflinePassword({
        email: "alice@example.com",
        password: "ValidPassword123!",
        dbPath: join(dbPath, "nonexistent.db"),
      }),
      /SQLite database not found/,
    );
  });
});
