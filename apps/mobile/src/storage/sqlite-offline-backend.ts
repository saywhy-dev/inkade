import {
  asDocumentId,
  asWorkspaceId,
  batchOutlineNodesInputSchema,
  createDocumentInputSchema,
  isPlainRecord,
  isValidDailyDate,
  updateDocumentInputSchema,
} from "@inkade/core";
import type {
  OfflineMutationLastError,
  OfflineMutationPayload,
  OfflineMutationQueueBackend,
  OfflineQueuedMutation,
} from "@inkade/sdk/offline";

export type SqliteBindPrimitive = string | number | null;

export interface SqliteDbDriver {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: readonly SqliteBindPrimitive[]): Promise<unknown>;
  getFirstAsync<T>(source: string, params: readonly SqliteBindPrimitive[]): Promise<T | null>;
  getAllAsync<T>(source: string, params: readonly SqliteBindPrimitive[]): Promise<T[]>;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS offline_mutations (
    id TEXT PRIMARY KEY NOT NULL,
    queued_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_offline_mutations_queued ON offline_mutations(queued_at);
`;

async function openDefaultExpoSqliteDriver(): Promise<SqliteDbDriver> {
  const sqlite = await import("expo-sqlite");
  const db = await sqlite.openDatabaseAsync("inkade-mobile-offline.db");
  return {
    execAsync: (sql) => db.execAsync(sql),
    runAsync: (sql, params) => db.runAsync(sql, [...params]),
    getFirstAsync: <T>(sql: string, params: readonly SqliteBindPrimitive[]) =>
      db.getFirstAsync<T>(sql, [...params]),
    getAllAsync: <T>(sql: string, params: readonly SqliteBindPrimitive[]) =>
      db.getAllAsync<T>(sql, [...params]),
  };
}

function parseLastError(raw: unknown): OfflineMutationLastError | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.message !== "string" || typeof raw.at !== "string") return null;
  if (raw.status !== undefined && (typeof raw.status !== "number" || !Number.isFinite(raw.status))) {
    return null;
  }
  if (raw.code !== undefined && typeof raw.code !== "string") {
    return null;
  }
  return {
    message: raw.message,
    at: raw.at,
    ...(typeof raw.status === "number" ? { status: raw.status } : {}),
    ...(typeof raw.code === "string" ? { code: raw.code } : {}),
  };
}

function parseMutationPayload(raw: Record<string, unknown>): OfflineMutationPayload | null {
  if (typeof raw.workspaceId !== "string" || raw.workspaceId.trim().length === 0) {
    return null;
  }
  const workspaceId = asWorkspaceId(raw.workspaceId);

  switch (raw.kind) {
    case "create_document": {
      const parsedInput = createDocumentInputSchema.safeParse(raw.input);
      if (!parsedInput.success) return null;
      const clientTempId = typeof raw.clientTempId === "string" ? raw.clientTempId : undefined;
      return {
        kind: "create_document",
        workspaceId,
        ...(clientTempId !== undefined ? { clientTempId } : {}),
        input: parsedInput.data,
      };
    }
    case "update_document": {
      if (typeof raw.documentId !== "string" || raw.documentId.trim().length === 0) return null;
      const parsedInput = updateDocumentInputSchema.safeParse(raw.input);
      if (!parsedInput.success) return null;
      return {
        kind: "update_document",
        workspaceId,
        documentId: asDocumentId(raw.documentId),
        input: parsedInput.data,
      };
    }
    case "batch_outline": {
      if (typeof raw.documentId !== "string" || raw.documentId.trim().length === 0) return null;
      const parsedInput = batchOutlineNodesInputSchema.safeParse(raw.input);
      if (!parsedInput.success) return null;
      return {
        kind: "batch_outline",
        workspaceId,
        documentId: asDocumentId(raw.documentId),
        input: parsedInput.data,
      };
    }
    case "daily_append": {
      if (typeof raw.date !== "string" || !isValidDailyDate(raw.date)) return null;
      if (!isPlainRecord(raw.input) || typeof raw.input.contentMarkdown !== "string") return null;
      const { checked, authorType } = raw.input;
      if (checked !== undefined && checked !== null && typeof checked !== "boolean") return null;
      if (authorType !== undefined && authorType !== "human" && authorType !== "agent") return null;
      return {
        kind: "daily_append",
        workspaceId,
        date: raw.date,
        input: {
          contentMarkdown: raw.input.contentMarkdown,
          ...(checked !== undefined ? { checked } : {}),
          ...(authorType !== undefined ? { authorType } : {}),
        },
      };
    }
    default:
      return null;
  }
}

export function parseStoredOfflineMutation(raw: unknown): OfflineQueuedMutation | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.length === 0) return null;
  if (typeof raw.queuedAt !== "string" || raw.queuedAt.length === 0) return null;
  if (typeof raw.attempts !== "number" || !Number.isInteger(raw.attempts) || raw.attempts < 0) {
    return null;
  }

  const payload = parseMutationPayload(raw);
  if (!payload) return null;

  const base = {
    ...payload,
    id: raw.id,
    queuedAt: raw.queuedAt,
    attempts: raw.attempts,
  };

  if (raw.status === undefined || raw.status === "pending") {
    return raw.status === "pending" ? { ...base, status: "pending" } : base;
  }

  if (raw.status === "retry_wait") {
    const lastError = parseLastError(raw.lastError);
    if (typeof raw.nextRetryAt !== "string" || !lastError) return null;
    return {
      ...base,
      status: "retry_wait",
      nextRetryAt: raw.nextRetryAt,
      lastError,
    };
  }

  if (raw.status === "dead_letter") {
    const lastError = parseLastError(raw.lastError);
    if (raw.nextRetryAt !== null || !lastError) return null;
    return {
      ...base,
      status: "dead_letter",
      nextRetryAt: null,
      lastError,
    };
  }

  if (raw.status === "evicted") {
    if (raw.lastError !== undefined) {
      const lastError = parseLastError(raw.lastError);
      if (!lastError) return null;
      return { ...base, status: "evicted", nextRetryAt: null, lastError };
    }
    return { ...base, status: "evicted", nextRetryAt: null };
  }

  return null;
}

export class SqliteOfflineCacheBackend implements OfflineMutationQueueBackend {
  private initPromise: Promise<SqliteDbDriver> | null = null;

  constructor(private readonly driverFactory: () => Promise<SqliteDbDriver> = openDefaultExpoSqliteDriver) {}

  private async getDb(): Promise<SqliteDbDriver> {
    if (!this.initPromise) {
      this.initPromise = this.driverFactory()
        .then(async (driver) => {
          await driver.execAsync(SCHEMA_SQL);
          return driver;
        })
        .catch((err) => {
          this.initPromise = null;
          throw err;
        });
    }
    return this.initPromise;
  }

  async listMutations(): Promise<readonly OfflineQueuedMutation[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<{ readonly id?: string; readonly payload_json: string }>(
      "SELECT id, payload_json FROM offline_mutations ORDER BY queued_at ASC, id ASC",
      [],
    );
    const mutations: OfflineQueuedMutation[] = [];
    for (const row of rows) {
      const rowId = typeof row.id === "string" ? row.id : null;
      let decoded: unknown;
      try {
        decoded = JSON.parse(row.payload_json) as unknown;
      } catch (err) {
        console.warn("[mobile-offline] skipped corrupted mutation row: invalid JSON", {
          rowId,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      const validated = parseStoredOfflineMutation(decoded);
      if (!validated) {
        console.warn("[mobile-offline] skipped corrupted mutation row: schema validation failed", {
          rowId,
        });
        continue;
      }
      mutations.push(validated);
    }
    return mutations;
  }

  async putMutation(mutation: OfflineQueuedMutation): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      `INSERT INTO offline_mutations (id, queued_at, attempts, payload_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         queued_at = excluded.queued_at,
         attempts = excluded.attempts,
         payload_json = excluded.payload_json`,
      [mutation.id, mutation.queuedAt, mutation.attempts, JSON.stringify(mutation)],
    );
  }

  async deleteMutation(mutationId: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync("DELETE FROM offline_mutations WHERE id = ?", [mutationId]);
  }

  async clearMutations(): Promise<void> {
    const db = await this.getDb();
    await db.runAsync("DELETE FROM offline_mutations", []);
  }
}
