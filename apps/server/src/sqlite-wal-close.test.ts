import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp } from "./app.ts";

const tempDirs: string[] = [];

function makeDbDir(): { readonly dir: string; readonly dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "inkade-wal-close-"));
  tempDirs.push(dir);
  return { dir, dbPath: join(dir, "inkade.db") };
}

function countDocuments(dbPath: string): number {
  const probe = new Database(dbPath, { readonly: true });
  try {
    return (probe.query("SELECT count(*) AS n FROM documents").get() as { readonly n: number }).n;
  } finally {
    probe.close();
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort temp cleanup
    }
  }
});

describe("SQLite WAL close/teardown safety", () => {
  test("a clean close retires the empty WAL/SHM sidecars and keeps the database reopenable", async () => {
    const { dir, dbPath } = makeDbDir();
    const app = createInkadeApp({ dbPath, dataDir: dir, localAutoAuth: true });
    await app.ready;
    app.close();

    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);

    // The exclusive-lock probe must never leave a lingering lock behind: reopening the same path
    // has to work (a leaked `locking_mode = EXCLUSIVE` used to make this fail with SQLITE_BUSY).
    const reopened = createInkadeApp({ dbPath, dataDir: dir, localAutoAuth: true });
    await reopened.ready;
    const whoami = await reopened.app.request("http://127.0.0.1/api/v1/whoami");
    expect(whoami.status).toBe(200);
    await whoami.text();
    reopened.close();
    expect(countDocuments(dbPath)).toBeGreaterThanOrEqual(0);
  });

  test("INKADE_SQLITE_WAL_CLEANUP=false keeps WAL mode plus sidecars for a Litestream replicator", async () => {
    const { dir, dbPath } = makeDbDir();
    const previous = process.env.INKADE_SQLITE_WAL_CLEANUP;
    process.env.INKADE_SQLITE_WAL_CLEANUP = "false";
    try {
      const app = createInkadeApp({ dbPath, dataDir: dir, localAutoAuth: true });
      await app.ready;
      app.close();
    } finally {
      if (previous === undefined) {
        delete process.env.INKADE_SQLITE_WAL_CLEANUP;
      } else {
        process.env.INKADE_SQLITE_WAL_CLEANUP = previous;
      }
    }

    expect(existsSync(`${dbPath}-wal`)).toBe(true);
    const probe = new Database(dbPath, { readonly: true });
    try {
      expect(
        (probe.query("PRAGMA journal_mode").get() as { readonly journal_mode: string }).journal_mode,
      ).toBe("wal");
    } finally {
      probe.close();
    }
    // The database must stay reopenable by the next boot after a replicated shutdown.
    expect(countDocuments(dbPath)).toBeGreaterThan(0);
  });

  test("a live peer connection blocks the exclusive-exit proof and keeps the sidecars", async () => {
    const { dir, dbPath } = makeDbDir();
    const app = createInkadeApp({ dbPath, dataDir: dir, localAutoAuth: true });
    await app.ready;
    const created = await app.app.request("http://127.0.0.1/api/v1/documents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: "spc_inbox",
        kind: "article",
        title: "WAL Reader Doc",
        contentMarkdown: "wal reader body",
      }),
    });
    expect(created.status).toBe(201);
    await created.text();
    const writtenBefore = countDocuments(dbPath);

    // A second connection holding an open read transaction is a real, detectable peer.
    const peer = new Database(dbPath);
    peer.exec("PRAGMA busy_timeout = 3000;");
    peer.exec("BEGIN;");
    const peerCount = (peer.query("SELECT count(*) AS n FROM documents").get() as { n: number }).n;
    expect(peerCount).toBe(writtenBefore);

    app.close();

    // No exclusive exit was proven, so the sidecars are left untouched.
    expect(existsSync(`${dbPath}-wal`)).toBe(true);
    // The live connection keeps working and the committed rows survive.
    expect(
      (peer.query("SELECT count(*) AS n FROM documents").get() as { n: number }).n,
    ).toBe(writtenBefore);
    peer.exec("COMMIT;");
    peer.close();

    expect(countDocuments(dbPath)).toBe(writtenBefore);
  });
});
