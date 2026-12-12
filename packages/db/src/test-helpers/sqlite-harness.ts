import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InkadeError,
  type DocumentKind,
  type DocumentRecord,
  type OutlineNode,
  type OutlineNodeId,
  type SpaceId,
  type Workspace,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  type InkadeRepositories,
  type InkadeSqliteDb,
  type SeedMode,
} from "../index.ts";

export interface TestSqliteContext {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
  readonly repos: InkadeRepositories;
  readonly workspace: Workspace;
  readonly dbPath: string;
  readonly tempDir: string | null;
  close(): void;
}

export interface CreateTestSqliteOptions {
  readonly fileBacked?: boolean | undefined;
  readonly dailyDate?: string | undefined;
  readonly skipSeed?: boolean | undefined;
  readonly seedMode?: SeedMode | undefined;
  readonly foreignKeys?: boolean | undefined;
}

/**
 * Creates an isolated SQLite database and repository bundle for DB unit/integration tests.
 * Always call `ctx.close()` (or prefer `withTestDb`) to release handles and temp dirs.
 */
async function createTestSqliteContext(
  options: CreateTestSqliteOptions = {},
): Promise<TestSqliteContext> {
  const tempDir = options.fileBacked ? mkdtempSync(join(tmpdir(), "inkade-db-test-")) : null;
  const dbPath = tempDir ? join(tempDir, "inkade.db") : ":memory:";
  const { sqlite, db } = createSqliteDatabase(dbPath);
  if (options.foreignKeys) {
    sqlite.exec("PRAGMA foreign_keys = ON;");
  }
  const repos = createSqliteRepositories(sqlite, db);
  const seeded = options.skipSeed
    ? null
    : await seedDefaultWorkspace(repos, {
        dailyDate: options.dailyDate ?? "2026-11-26",
        mode: options.seedMode ?? "full",
      });

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    try {
      sqlite.close();
    } catch {
      // ignore already closed
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  };

  return {
    sqlite,
    db,
    repos,
    workspace: seeded?.workspace ?? ({
      id: "ws_default",
      name: "Default",
      slug: "default",
      createdAt: "2026-11-26T00:00:00.000Z",
      updatedAt: "2026-11-26T00:00:00.000Z",
    } as Workspace),
    dbPath,
    tempDir,
    close,
  };
}

/**
 * Runs an async test callback with an isolated SQLite database and guaranteed teardown.
 */
export async function withTestDb<T>(
  fn: (ctx: TestSqliteContext) => Promise<T>,
  options: CreateTestSqliteOptions = {},
): Promise<T> {
  const ctx = await createTestSqliteContext(options);
  try {
    return await fn(ctx);
  } finally {
    ctx.close();
  }
}

export async function seedTestDocument(
  ctx: TestSqliteContext,
  overrides: {
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly title?: string | undefined;
    readonly contentMarkdown?: string | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly dailyDate?: string | undefined;
    readonly sourceUrl?: string | undefined;
  } = {},
): Promise<DocumentRecord> {
  return await ctx.repos.document.createDocument(ctx.workspace.id, {
    spaceId: overrides.spaceId ?? DEFAULT_SPACE_IDS.research,
    kind: overrides.kind ?? "article",
    title: overrides.title ?? "Test Document",
    contentMarkdown: overrides.contentMarkdown ?? "# Test Document\n\nBody.",
    tags: overrides.tags ? [...overrides.tags] : [],
    ...(overrides.dailyDate !== undefined ? { dailyDate: overrides.dailyDate } : {}),
    ...(overrides.sourceUrl !== undefined ? { sourceUrl: overrides.sourceUrl } : {}),
  });
}

export async function seedTestOutlineNode(
  ctx: TestSqliteContext,
  documentId: DocumentRecord["id"],
  overrides: {
    readonly parentNodeId?: OutlineNodeId | null | undefined;
    readonly contentMarkdown?: string | undefined;
    readonly checked?: boolean | null | undefined;
    readonly orderKey?: string | undefined;
  } = {},
): Promise<OutlineNode> {
  return await ctx.repos.outline.createOutlineNode(ctx.workspace.id, {
    documentId,
    parentNodeId: overrides.parentNodeId ?? null,
    contentMarkdown: overrides.contentMarkdown ?? "Outline test node",
    checked: overrides.checked ?? null,
    ...(overrides.orderKey !== undefined ? { orderKey: overrides.orderKey } : {}),
  });
}

/**
 * Awaits a promise expected to reject with an `InkadeError` of the given code.
 */
export async function expectInkadeError(
  promise: Promise<unknown>,
  expectedCode: InkadeError["code"],
): Promise<InkadeError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof InkadeError) {
      if (err.code !== expectedCode) {
        throw new Error(`Expected InkadeError(${expectedCode}), received InkadeError(${err.code}): ${err.message}`);
      }
      return err;
    }
    throw new Error(`Expected InkadeError(${expectedCode}), received: ${String(err)}`);
  }
  throw new Error(`Expected promise to reject with InkadeError(${expectedCode}), but it resolved`);
}
