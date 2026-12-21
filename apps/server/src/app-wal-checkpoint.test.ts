import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp } from "./app.ts";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("file-backed app idle WAL checkpoint & clean shutdown", () => {
  test("applies WAL PRAGMAs and shuts down cleanly without hanging timers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-app-wal-"));
    dirs.push(dir);
    const instance = createInkadeApp({
      dbPath: join(dir, "app.db"),
      dataDir: dir,
      localAutoAuth: true,
      seedMode: "structure_only",
      authSecret: "test-secret-that-is-longer-than-32-chars-0123456789",
    });
    await instance.ready;

    const autoCkpt = instance.sqlite
      .query<{ wal_autocheckpoint: number }, []>("PRAGMA wal_autocheckpoint;")
      .get();
    const sizeLimit = instance.sqlite
      .query<{ journal_size_limit: number }, []>("PRAGMA journal_size_limit;")
      .get();
    const cacheSize = instance.sqlite
      .query<{ cache_size: number }, []>("PRAGMA cache_size;")
      .get();
    expect(autoCkpt?.wal_autocheckpoint).toBe(16_384);
    expect(sizeLimit?.journal_size_limit).toBe(134_217_728);
    expect(cacheSize?.cache_size).toBe(-16_000);

    await instance.shutdown();
  });
});
