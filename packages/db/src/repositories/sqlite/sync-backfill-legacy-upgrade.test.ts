import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asSpaceId, asUserId, asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import {
  documents,
  entityTags,
  projects,
  spaces,
  tasks,
  workflowStates,
  workspaces,
} from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

const WS_ID = asWorkspaceId("ws_default");
const SPC_RESEARCH = asSpaceId("spc_research");
const SPC_INBOX = asSpaceId("spc_inbox");
const LEGACY_DOC_IDS = ["doc_legacy_cjk", "doc_legacy_en"] as const;
const TS = "2026-02-01T00:00:00.000Z";

function seedPreSyncEntities(db: ReturnType<typeof createSqliteDatabase>["db"]): void {
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("user_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values([
    { id: SPC_INBOX, workspaceId: WS_ID, slug: "inbox", name: "Inbox", defaultKind: "clip", sortOrder: 20, createdAt: TS, updatedAt: TS },
    { id: SPC_RESEARCH, workspaceId: WS_ID, slug: "research", name: "Research", defaultKind: "article", sortOrder: 30, createdAt: TS, updatedAt: TS },
  ]).run();
  for (const [docId, spaceId] of [[LEGACY_DOC_IDS[0], SPC_RESEARCH], [LEGACY_DOC_IDS[1], SPC_INBOX]] as const) {
    upsertObjectRootSync(db, { entityType: "document", entityId: docId, workspaceId: WS_ID, spaceId });
  }
  db.insert(documents).values([
    { id: LEGACY_DOC_IDS[0], workspaceId: WS_ID, spaceId: SPC_RESEARCH, kind: "article", title: "旧版中文笔记", slug: "legacy-cjk", contentMarkdown: "# 旧版中文笔记", contentText: "旧版中文笔记", createdAt: TS, updatedAt: TS },
    { id: LEGACY_DOC_IDS[1], workspaceId: WS_ID, spaceId: SPC_INBOX, kind: "clip", title: "Legacy English Clip", slug: "legacy-en", contentMarkdown: "Legacy body", contentText: "Legacy body", createdAt: TS, updatedAt: TS },
  ]).run();
  db.insert(workflowStates).values({ id: "wst_todo", workspaceId: WS_ID, scopeType: "workspace", name: "Todo", category: "unstarted", position: 0, isDefault: true, createdAt: TS, updatedAt: TS }).run();
  upsertObjectRootSync(db, { entityType: "project", entityId: "prj_pre", workspaceId: WS_ID, spaceId: SPC_RESEARCH });
  db.insert(projects).values({ id: "prj_pre", workspaceId: WS_ID, spaceId: SPC_RESEARCH, slug: "pre-proj", keyPrefix: "PRE", name: "Pre Project", createdAt: TS, updatedAt: TS }).run();
  upsertObjectRootSync(db, { entityType: "task", entityId: "tsk_pre", workspaceId: WS_ID, spaceId: SPC_RESEARCH });
  db.insert(tasks).values({ id: "tsk_pre", workspaceId: WS_ID, spaceId: SPC_RESEARCH, projectId: "prj_pre", orderKey: "a0", title: "Pre Task", statusId: "wst_todo", createdAt: TS, updatedAt: TS }).run();
  db.insert(entityTags).values({ id: "etg_pre", workspaceId: WS_ID, spaceId: SPC_RESEARCH, entityType: "document", entityId: LEGACY_DOC_IDS[0], tagKey: "archive", createdAt: TS }).run();
}

function checksummedIds(sqlite: ReturnType<typeof createSqliteDatabase>["sqlite"], entityType: string): string[] {
  return sqlite
    .query<{ entity_id: string }, [string]>(`SELECT entity_id FROM sync_entity_checksums WHERE entity_type = ? ORDER BY entity_id`)
    .all(entityType)
    .map((r) => r.entity_id);
}

describe("pre-existing row sync checksum backfill", () => {
  test("startup seed checksums do not mask un-tracked pre-existing documents, tasks, or projects during bootstrap_full", async () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-sync-backfill-"));
    try {
      const dbPath = join(root, "inkade.db");
      const first = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      
      seedPreSyncEntities(first.db);
      first.sqlite.close();

      const upgraded = createSqliteDatabase(dbPath, { useInlineMigrations: true });

      
      try {
        const syncRepo = createInkadeDbKernel(upgraded.sqlite, upgraded.db).syncAudit;
        // Seed a brand new document checksum before backfill (simulates partial startup seed)
        upsertObjectRootSync(upgraded.db, { entityType: "document", entityId: "doc_seeded_welcome", workspaceId: WS_ID, spaceId: SPC_RESEARCH, createdAt: TS, updatedAt: TS });
        upgraded.db.insert(documents).values({ id: "doc_seeded_welcome", workspaceId: WS_ID, spaceId: SPC_RESEARCH, kind: "article", title: "Welcome", slug: "welcome", createdAt: TS, updatedAt: TS }).run();
        recordSyncChangeSync(upgraded.sqlite, WS_ID, [
          { entityType: "document", entityId: "doc_seeded_welcome", op: "put", scopeRootType: "document", scopeRootId: "doc_seeded_welcome", spaceId: SPC_RESEARCH, entitySubtype: "article", visibility: "user", occurredAt: TS },
        ], TS);
        expect(checksummedIds(upgraded.sqlite, "document")).toEqual(["doc_seeded_welcome"]);

        const snapshot = await syncRepo.getBootstrapSnapshot(WS_ID, { allowedSpaceIds: "*", principalKey: "user:owner" }, { mode: "bootstrap_full" });
        const docIds = snapshot.candidates.filter((c) => c.entityType === "document").map((c) => c.entityId);
        expect(docIds).toContain("doc_seeded_welcome");
        expect(docIds).toContain(LEGACY_DOC_IDS[0]);
        expect(docIds).toContain(LEGACY_DOC_IDS[1]);
        expect(snapshot.candidates.some((c) => c.entityType === "project" && c.entityId === "prj_pre")).toBe(true);
        expect(snapshot.candidates.some((c) => c.entityType === "task" && c.entityId === "tsk_pre")).toBe(true);
        expect(snapshot.candidates.some((c) => c.entityType === "entity_tag" && c.entityId === "etg_pre")).toBe(true);
      } finally {
        upgraded.sqlite.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("repeated boots stay idempotent after checksum backfill", async () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-sync-idempotent-"));
    try {
      const dbPath = join(root, "inkade.db");
      const initial = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      
      seedPreSyncEntities(initial.db);
      initial.sqlite.close();

      const scope = { allowedSpaceIds: "*" as const, principalKey: "user:owner" };
      const counts: number[] = [];
      for (let boot = 0; boot < 3; boot += 1) {
        const bundle = createSqliteDatabase(dbPath, { useInlineMigrations: true });
        
        try {
          const syncRepo = createInkadeDbKernel(bundle.sqlite, bundle.db).syncAudit;
          const snapshot = await syncRepo.getBootstrapSnapshot(WS_ID, scope, { mode: "bootstrap_full" });
          expect(snapshot.candidates.map((c) => c.entityId)).toContain(LEGACY_DOC_IDS[0]);
          expect(snapshot.candidates.map((c) => c.entityId)).toContain(LEGACY_DOC_IDS[1]);
          counts.push(checksummedIds(bundle.sqlite, "document").length);
        } finally {
          bundle.sqlite.close();
        }
      }
      expect(new Set(counts).size).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
