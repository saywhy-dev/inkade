import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { asWorkspaceId } from "../packages/core/src/index.ts";
import { createSqliteDatabase, createSqliteRepositories } from "../packages/db/src/index.ts";

export async function runDbReindexProperties(options: {
  readonly dbPath: string;
  readonly workspaceId?: string | undefined;
}): Promise<{ readonly dbPath: string; readonly indexedRows: number }> {
  const dbPath = resolve(options.dbPath);
  const { sqlite, db } = createSqliteDatabase(dbPath);
  try {
    const repos = createSqliteRepositories(sqlite, db);
    const indexedRows = await repos.entityProperty.reindexAllProperties(
      options.workspaceId ? asWorkspaceId(options.workspaceId) : undefined,
    );
    return { dbPath, indexedRows };
  } finally {
    sqlite.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      db: { type: "string" },
      workspace: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const dbPath = values.db ?? process.env.INKADE_DB_PATH ?? "data/inkade.db";
  const result = await runDbReindexProperties({ dbPath, workspaceId: values.workspace });
  console.log(JSON.stringify(result, null, 2));
}
