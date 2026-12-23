import { asSpaceId, asWorkspaceId, isPlainRecord, AUDIT_PRINCIPAL_KINDS, TOKEN_PERMISSIONS } from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { join } from "node:path";
import { LocalVaultBlobStore, type LocalVaultFileSystem } from "../storage/local-vault-blobs.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import { registerLocalVault } from "../storage/local-vault-registry.ts";
import {
  LocalVaultWriter,
  openLocalVaultStore,
  type LocalVaultStoreHandle,
} from "../storage/local-vault-store.ts";

export const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_mig_target"),
  principalKind: AUDIT_PRINCIPAL_KINDS.byKey.Token,
  tokenId: "tok_mig_1" as WhoAmIScopeResponse["tokenId"],
  tokenName: "Migration Token",
  userId: null,
  serverInstanceId: "srv_mig_1",
  scope: {
    permission: TOKEN_PERMISSIONS.byKey.Write,
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: false,
  },
  effectiveSummary: {
    permission: TOKEN_PERMISSIONS.byKey.Write,
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: false,
  },
  visibleSpaces: [
    {
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_mig_target"),
      parentId: null,
      slug: "notes",
      name: "Notes",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    },
  ],
};

export function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export async function openTempVaultFixture(tmpDir: string) {
  const vaultId = createLocalVaultId();
  const { Database } = await import("bun:sqlite");
  const sqliteDb = new Database(join(tmpDir, "vault.db"));
  const migDb = new Database(join(tmpDir, "mig.db"));
  type SqlBindings = Parameters<ReturnType<typeof sqliteDb.prepare>["run"]>;
  const makeExecutor = (db: InstanceType<typeof Database>) => ({
    exec: (sql: string) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql: string, params: readonly unknown[] = []) => {
      const res = db.prepare(sql).run(...(params as SqlBindings));
      return Promise.resolve({ changes: res.changes, lastInsertRowid: Number(res.lastInsertRowid) });
    },
    get: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null),
    all: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]),
  });
  const memFiles = new Map<string, Uint8Array>();
  const blobFs: LocalVaultFileSystem = {
    ensureDir: () => Promise.resolve(),
    writeBytes: (p, b) => {
      memFiles.set(p, new Uint8Array(b));
      return Promise.resolve();
    },
    readBytes: (p) => Promise.resolve(memFiles.get(p) ?? null),
    getSize: (p) => Promise.resolve(memFiles.get(p)?.byteLength ?? null),
    exists: (p) => Promise.resolve(memFiles.has(p)),
    rename: (from, to) => {
      const data = memFiles.get(from);
      if (data) {
        memFiles.set(to, data);
        memFiles.delete(from);
      }
      return Promise.resolve();
    },
    deleteFile: (p) => {
      memFiles.delete(p);
      return Promise.resolve();
    },
    listFiles: () => Promise.resolve([]),
  };
  const kv = new Map<string, string>();
  const readKey = (k: string) => kv.get(k) ?? null;
  const writeKey = (k: string, v: string) => {
    kv.set(k, v);
  };
  registerLocalVault(vaultId, { readKey, writeKey });
  const handle = await openLocalVaultStore(vaultId, { executor: makeExecutor(sqliteDb) });
  const writer = new LocalVaultWriter({ handle });
  const blobs = new LocalVaultBlobStore({ handle, fs: blobFs });
  const close = async () => {
    await handle.close();
    sqliteDb.close();
    migDb.close();
  };
  return { vaultId, sqliteDb, migDb, makeExecutor, kv, readKey, writeKey, handle, writer, blobs, close };
}

export async function patchStoredEntityData(
  handle: LocalVaultStoreHandle,
  entityType: string,
  entityId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const existing = await handle.stores.executor.get<{ readonly data_json?: string }>(
    "SELECT data_json FROM local_replica_entities WHERE entity_type = ? AND entity_id = ?",
    [entityType, entityId],
  );
  const base: Record<string, unknown> = {};
  if (existing?.data_json) {
    const parsed: unknown = JSON.parse(existing.data_json);
    if (isPlainRecord(parsed)) {
      for (const [key, value] of Object.entries(parsed)) base[key] = value;
    }
  }
  await handle.stores.executor.run(
    "UPDATE local_replica_entities SET data_json = ? WHERE entity_type = ? AND entity_id = ?",
    [JSON.stringify({ ...base, ...patch }), entityType, entityId],
  );
}

export async function insertStoredEntity(
  handle: LocalVaultStoreHandle,
  entity: {
    readonly entityType: string;
    readonly entityId: string;
    readonly spaceId: string | null;
    readonly data: Record<string, unknown>;
  },
): Promise<void> {
  await handle.stores.executor.run(
    "INSERT OR REPLACE INTO local_replica_entities (entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id, sync_seq, version, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      `${entity.entityType}:${entity.entityId}`,
      entity.entityType,
      entity.entityId,
      entity.spaceId,
      entity.entityType,
      entity.entityId,
      10000,
      1,
      "2026-01-01T00:00:00.000Z",
      JSON.stringify(entity.data),
    ],
  );
}
