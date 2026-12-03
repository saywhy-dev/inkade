import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  seedDefaultWorkspace,
} from "../packages/db/src/index.ts";

export type DbMigrationMode = "reset";

export interface DbMigrationReport {
  readonly mode: DbMigrationMode;
  readonly dbPath: string;
  readonly backupPath: string | null;
  readonly migratedTables: Readonly<Record<string, number>>;
  readonly backfilledFtsRows: number;
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    const candidate = `${dbPath}${suffix}`;
    if (existsSync(candidate)) {
      rmSync(candidate, { force: true });
    }
  }
}

export function backupSqliteDatabase(dbPath: string): string | null {
  if (!existsSync(dbPath)) {
    return null;
  }

  // Checkpoint WAL so the backup copy captures committed pages cleanly.
  const src = new Database(dbPath);
  try {
    src.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally {
    src.close();
  }

  const backupDir = join(dirname(dbPath), "backups");
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const baseName = basename(dbPath, ".db");
  const backupPath = join(backupDir, `${baseName}-pre-refactor-${stamp}.db`);
  copyFileSync(dbPath, backupPath);
  const backupDb = new Database(backupPath);
  try {
    backupDb.exec("PRAGMA journal_mode = DELETE;");
  } finally {
    backupDb.close();
  }
  return backupPath;
}

export async function runDbResetOrMigrate(options: {
  readonly mode?: DbMigrationMode | undefined;
  readonly dbPath: string;
}): Promise<DbMigrationReport> {
  const mode = options.mode ?? "reset";
  if (mode !== "reset") {
    throw new Error(`Unsupported DB reset mode "${String(mode)}"; only "reset" is supported`);
  }

  const dbPath = resolve(options.dbPath);
  const backupPath = backupSqliteDatabase(dbPath);
  removeDbFiles(dbPath);

  const { sqlite, db } = createSqliteDatabase(dbPath);
  try {
    const repos = createSqliteRepositories(sqlite, db);
    await seedDefaultWorkspace(repos);
    const check = sqlite.query<{ integrity_check: string }, []>("PRAGMA integrity_check;").get();
    if (check?.integrity_check !== "ok") {
      throw new Error(`SQLite integrity check failed: ${check?.integrity_check ?? "unknown"}`);
    }
    const docCount =
      sqlite.query<{ c: number }, []>("SELECT count(*) AS c FROM documents").get()?.c ?? 0;
    return {
      mode: "reset",
      dbPath,
      backupPath,
      migratedTables: { documents: docCount },
      backfilledFtsRows:
        sqlite.query<{ c: number }, []>("SELECT count(*) AS c FROM search_fts").get()?.c ?? 0,
    };
  } finally {
    sqlite.close();
  }
}

export function parseDbResetArgs(argv: readonly string[]): {
  readonly mode: DbMigrationMode;
  readonly dbPath: string;
} {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      mode: { type: "string" },
      db: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });

  const mode = values.mode ?? "reset";
  if (mode !== "reset") {
    throw new Error(
      `Usage: bun run scripts/db-reset-or-migrate.ts [--mode=reset] [--db=data/inkade.db] (unsupported mode "${mode}")`,
    );
  }
  const dbPath = values.db ?? process.env.INKADE_DB_PATH ?? "data/inkade.db";
  return { mode: "reset", dbPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseDbResetArgs(process.argv.slice(2));
  const report = await runDbResetOrMigrate(args);
  console.log(JSON.stringify(report, null, 2));
}
