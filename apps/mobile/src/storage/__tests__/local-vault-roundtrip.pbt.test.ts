import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import {
  asDocumentId,
  asOutlineNodeId,
  asProjectMilestoneId,
  asUserId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITIES,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  PROJECT_STATUSES,
  stripMarkdownToExcerpt,
  stripMarkdownToPlainText,
  TASK_PRIORITIES,
  TASK_RECURRENCE_MODES,
  TASK_SCHEDULE_SLOTS,
  TASK_SOURCE_KINDS,
  type OpenEntityType,
} from "@inkade/core";
import {
  ENTITY_FIELD_MATRIX,
  type ParityDisposition,
  type ParityEntity,
} from "@inkade/core/parity";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  normalizeLocalVaultDocument,
  normalizeLocalVaultLink,
  normalizeLocalVaultOutlineNode,
  normalizeLocalVaultProject,
  normalizeLocalVaultSpace,
  normalizeLocalVaultTask,
} from "../../shell/local-vault-normalizers.ts";
import { createLocalVaultId } from "../local-vault-id.ts";
import {
  LocalVaultCorruptEntityError,
  type LocalVaultCorruptEntityReason,
} from "../local-vault-sqlite-ops.ts";
import {
  LocalVaultWriter,
  openLocalVaultStore,
  resetLocalVaultHandleCacheForTesting,
} from "../local-vault-store.ts";

const openDbs: Database[] = [];

afterEach(() => {
  resetLocalVaultHandleCacheForTesting();
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const exec: SqliteExecutor = {
    exec(sql: string) {
      db.exec(sql);
      return Promise.resolve();
    },
    run(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      const info = stmt.run(...((params ?? []) as Parameters<typeof stmt.run>));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get<T>(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      const row = stmt.get(...((params ?? []) as Parameters<typeof stmt.get>)) as T | null | undefined;
      return Promise.resolve(row ?? null);
    },
    all<T>(sql: string, params?: readonly unknown[]) {
      const stmt = db.prepare(sql);
      return Promise.resolve(stmt.all(...((params ?? []) as Parameters<typeof stmt.all>)) as T[]);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = await fn(exec);
        db.exec("COMMIT");
        return res;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return exec;
}

async function openVault() {
  const db = new Database(":memory:");
  openDbs.push(db);
  const executor = createBunSqliteExecutor(db);
  const handle = await openLocalVaultStore(createLocalVaultId(), { executor });
  const writer = new LocalVaultWriter({ handle });
  return { executor, writer };
}

async function readRawDataJson(
  executor: SqliteExecutor,
  entityType: OpenEntityType,
  entityId: string,
): Promise<Record<string, unknown>> {
  const row = await executor.get<{ readonly data_json: string }>(
    "SELECT data_json FROM local_replica_entities WHERE entity_key = ?",
    [`${entityType}:${entityId}`],
  );
  if (!row) throw new Error(`Missing entity row ${entityType}:${entityId}`);
  return JSON.parse(row.data_json) as Record<string, unknown>;
}

function fieldsWithLocalDisposition(
  entity: ParityEntity,
  dispositions: readonly ParityDisposition[],
): string[] {
  const allowed = new Set<ParityDisposition>(dispositions);
  const matrix = ENTITY_FIELD_MATRIX[entity] as Readonly<
    Record<string, Readonly<Record<string, ParityDisposition>>>
  >;
  return Object.entries(matrix)
    .filter(([, entry]) => {
      const disp = entry["localVaultReadWrite"];
      return disp !== undefined && allowed.has(disp);
    })
    .map(([field]) => field)
    .sort();
}

const KNOWN_LOCAL_STORAGE_EXTENSIONS: Readonly<Record<ParityEntity, readonly string[]>> = {
  Space: [],
  Document: ["aliases"],
  OutlineNode: [],
  Project: ["orderKey", "tags", "trashedAt"],
  Task: [],
  EntityLink: ["label"],
};

function assertPersistedKeysMatchMatrix(
  entity: ParityEntity,
  rawData: Record<string, unknown>,
): void {
  const roundtripFields = fieldsWithLocalDisposition(entity, ["roundtrip"]);
  const persistedKeys = new Set(Object.keys(rawData));
  for (const field of roundtripFields) {
    expect(persistedKeys.has(field), `${entity} missing roundtrip key "${field}"`).toBe(true);
  }
  const allowedKeys = new Set([
    ...fieldsWithLocalDisposition(entity, ["roundtrip", "server_managed", "remapped"]),
    ...KNOWN_LOCAL_STORAGE_EXTENSIONS[entity],
  ]);
  const unexpectedKeys = [...persistedKeys].filter((key) => !allowedKeys.has(key)).sort();
  expect(unexpectedKeys, `${entity} unexpected persisted keys`).toEqual([]);
}

const safeTokenArb = fc
  .stringMatching(/^[a-z0-9_-]{1,16}$/)
  .filter((value) => value.length > 0);
const safeTitleArb = fc
  .string({ minLength: 1, maxLength: 40 })
  .filter((value) => value.trim().length > 0);
const isoDateArb = fc.integer({ min: 0, max: 365 }).map((offset) => {
  const d = new Date(Date.UTC(2026, 0, 1 + offset));
  return d.toISOString().slice(0, 10);
});
const isoTimestampArb = fc.integer({ min: 0, max: 86_400_000 }).map((offsetMs) => {
  return new Date(Date.UTC(2026, 11, 1) + offsetMs).toISOString();
});
const markdownBodyArb = fc
  .tuple(safeTitleArb, safeTokenArb)
  .map(([heading, word]) => `# ${heading}\n\nParagraph with **${word}** and [[doc_ref|Alias]].`);

const EXPECTED_MATRIX_KEY_CHECKS = 20;

describe("Oracle 1: localVaultReadWrite parity round-trip PBT", () => {
  test("Space round-trips all matrix fields and preserves omitted fields on partial update", async () => {
    const { executor, writer } = await openVault();
    const roundtripFields = fieldsWithLocalDisposition("Space", ["roundtrip"]);
    let counter = 0;

    await fc.assert(
      fc.asyncProperty(
        safeTokenArb,
        safeTitleArb,
        safeTokenArb,
        fc.constantFrom(...DOCUMENT_KINDS.values),
        fc.integer({ min: -10, max: 50 }),
        isoTimestampArb,
        isoTimestampArb,
        async (slug, name, icon, defaultKind, sortOrder, createdAt, updatedAt) => {
          counter += 1;
          const id = `spc_pbt_${counter}`;
          const input = {
            id,
            workspaceId: "ws_local_pbt",
            parentId: "spc_parent",
            slug,
            name,
            icon,
            color: "indigo",
            defaultKind,
            guidanceDocId: "doc_guide",
            sortOrder,
            archivedAt: "2026-12-10T00:00:00.000Z",
            createdAt,
            updatedAt,
          };
          await writer.upsertSpace(input);
          const raw = await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Space, id);
          assertPersistedKeysMatchMatrix("Space", raw);
          const normalized = normalizeLocalVaultSpace(raw);
          expect(normalized).not.toBeNull();
          for (const field of roundtripFields) {
            expect(Reflect.get(normalized!, field), `Space.${field}`).toEqual(
              Reflect.get(input, field),
            );
          }

          await writer.upsertSpace({ id, slug, name: `${name}-patched`, updatedAt });
          const patched = normalizeLocalVaultSpace(
            await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Space, id),
          );
          expect(patched?.name).toBe(`${name}-patched`);
          expect(patched?.icon).toBe(icon);
          expect(patched?.guidanceDocId).toBe(asDocumentId("doc_guide"));
          expect(patched?.sortOrder).toBe(sortOrder);
        },
      ),
      { numRuns: EXPECTED_MATRIX_KEY_CHECKS },
    );
  });

  test("Document round-trips matrix fields, derives plain text/excerpt, and preserves omitted fields", async () => {
    const { executor, writer } = await openVault();
    const roundtripFields = fieldsWithLocalDisposition("Document", ["roundtrip"]);
    let counter = 0;

    await fc.assert(
      fc.asyncProperty(
        safeTitleArb,
        fc.constantFrom(...DOCUMENT_KINDS.values),
        fc.constantFrom(...DOCUMENT_STATUSES.values),
        fc.constantFrom(...DOCUMENT_VISIBILITIES.values),
        markdownBodyArb,
        safeTokenArb,
        fc.boolean(),
        isoDateArb,
        isoTimestampArb,
        isoTimestampArb,
        async (
          title,
          kind,
          docStatus,
          visibility,
          contentMarkdown,
          tag,
          pinned,
          dailyDate,
          createdAt,
          updatedAt,
        ) => {
          counter += 1;
          const id = `doc_pbt_${counter}`;
          const sourceMeta = { origin: "local_pbt", seq: counter };
          const properties = { stage: "alpha", count: counter };
          const triage = {
            archived: false,
            snoozedUntil: null,
            markedUnread: pinned,
            noteMarkdown: "triage note",
          };
          const input = {
            id,
            spaceId: "spc_doc",
            kind,
            visibility,
            triage,
            title,
            icon: "🧭",
            docStatus,
            slug: `slug-${counter}`,
            dailyDate,
            tags: [tag],
            sourceUrl: `https://example.com/${counter}`,
            sourceMeta,
            properties,
            readingMinutes: 4,
            pinned,
            trashedAt: null,
            createdAt,
            updatedAt,
            contentMarkdown,
          };
          await writer.upsertDocument(input);
          const raw = await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Document, id);
          assertPersistedKeysMatchMatrix("Document", raw);
          const normalized = normalizeLocalVaultDocument(raw);
          expect(normalized).not.toBeNull();
          for (const field of roundtripFields) {
            expect(Reflect.get(normalized!, field), `Document.${field}`).toEqual(
              Reflect.get(input, field),
            );
          }
          expect(normalized?.contentText).toBe(stripMarkdownToPlainText(contentMarkdown));
          expect(normalized?.excerpt).toBe(stripMarkdownToExcerpt(contentMarkdown));

          await writer.upsertDocument({
            id,
            spaceId: "spc_doc",
            kind,
            title: `${title}-v2`,
            updatedAt,
          });
          const patched = normalizeLocalVaultDocument(
            await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Document, id),
          );
          expect(patched?.title).toBe(`${title}-v2`);
          expect(patched?.sourceMeta).toEqual(sourceMeta);
          expect(patched?.triage).toEqual(triage);
          expect(patched?.readingMinutes).toBe(4);
          expect(patched?.docStatus).toBe(docStatus);
        },
      ),
      { numRuns: EXPECTED_MATRIX_KEY_CHECKS },
    );
  });

  test("OutlineNode round-trips all matrix fields, derives contentText/noteText, and preserves omitted fields", async () => {
    const { executor, writer } = await openVault();
    await writer.upsertDocument({
      id: "doc_outline_pbt",
      spaceId: "spc_out",
      kind: "outline",
      title: "Outline PBT",
    });
    const roundtripFields = fieldsWithLocalDisposition("OutlineNode", ["roundtrip"]);
    let counter = 0;

    await fc.assert(
      fc.asyncProperty(
        markdownBodyArb,
        markdownBodyArb,
        fc.option(fc.boolean(), { nil: null }),
        fc.boolean(),
        fc.constantFrom("human" as const, "agent" as const),
        isoTimestampArb,
        isoTimestampArb,
        async (contentMarkdown, noteMarkdown, checked, collapsed, authorType, createdAt, updatedAt) => {
          counter += 1;
          const id = `onode_pbt_${counter}`;
          const embeddedEntity = { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: `tsk_${counter}` };
          const input = {
            id,
            documentId: "doc_outline_pbt",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown,
            noteMarkdown,
            checked,
            collapsed,
            authorType,
            authorId: "usr_author",
            sourceBindingId: "bnd_src",
            mirrorOfNodeId: "onode_origin",
            rolledOverToDocId: "doc_roll",
            embeddedEntity,
            createdAt,
            updatedAt,
            deletedAt: null,
          };
          await writer.patchOutlineNodes("doc_outline_pbt", [{ op: "upsert", node: input }]);
          const raw = await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.OutlineNode, id);
          assertPersistedKeysMatchMatrix("OutlineNode", raw);
          const normalized = normalizeLocalVaultOutlineNode(raw);
          expect(normalized).not.toBeNull();
          for (const field of roundtripFields) {
            expect(Reflect.get(normalized!, field), `OutlineNode.${field}`).toEqual(
              Reflect.get(input, field),
            );
          }
          expect(normalized?.contentText).toBe(stripMarkdownToPlainText(contentMarkdown));
          expect(normalized?.noteText).toBe(stripMarkdownToPlainText(noteMarkdown));

          await writer.patchOutlineNodes("doc_outline_pbt", [
            { op: "upsert", node: { id, contentMarkdown: "Patched line", updatedAt } },
          ]);
          const patched = normalizeLocalVaultOutlineNode(
            await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.OutlineNode, id),
          );
          expect(patched?.contentMarkdown).toBe("Patched line");
          expect(patched?.noteMarkdown).toBe(noteMarkdown);
          expect(patched?.embeddedEntity).toEqual(embeddedEntity);
          expect(patched?.mirrorOfNodeId).toBe(asOutlineNodeId("onode_origin"));
          expect(patched?.rolledOverToDocId).toBe(asDocumentId("doc_roll"));
        },
      ),
      { numRuns: EXPECTED_MATRIX_KEY_CHECKS },
    );
  });

  test("Project round-trips all matrix fields and preserves omitted fields on partial update", async () => {
    const { executor, writer } = await openVault();
    const roundtripFields = fieldsWithLocalDisposition("Project", ["roundtrip"]);
    let counter = 0;

    await fc.assert(
      fc.asyncProperty(
        safeTitleArb,
        fc.constantFrom(...PROJECT_STATUSES.values),
        isoDateArb,
        isoDateArb,
        fc.integer({ min: 0, max: 100 }),
        isoTimestampArb,
        isoTimestampArb,
        async (name, status, startDate, targetDate, sortOrder, createdAt, updatedAt) => {
          counter += 1;
          const id = `prj_pbt_${counter}`;
          const input = {
            id,
            spaceId: "spc_prj",
            slug: `prj-${counter}`,
            keyPrefix: `P${String(counter % 90 + 10)}`,
            name,
            summary: `Summary ${counter}`,
            icon: "folder",
            color: "teal",
            status,
            leadId: "usr_lead",
            descriptionDocId: "doc_desc",
            guidanceDocId: "doc_guid",
            startDate,
            targetDate,
            properties: { budget: counter },
            sortOrder,
            archivedAt: null,
            createdAt,
            updatedAt,
          };
          await writer.upsertProject(input);
          const raw = await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Project, id);
          assertPersistedKeysMatchMatrix("Project", raw);
          const normalized = normalizeLocalVaultProject(raw);
          expect(normalized).not.toBeNull();
          for (const field of roundtripFields) {
            expect(Reflect.get(normalized!, field), `Project.${field}`).toEqual(
              Reflect.get(input, field),
            );
          }

          await writer.upsertProject({ id, spaceId: "spc_prj", name: `${name}-2`, updatedAt });
          const patched = normalizeLocalVaultProject(
            await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Project, id),
          );
          expect(patched?.name).toBe(`${name}-2`);
          expect(patched?.keyPrefix).toBe(input.keyPrefix);
          expect(patched?.leadId).toBe(asUserId("usr_lead"));
          expect(patched?.guidanceDocId).toBe(asDocumentId("doc_guid"));
        },
      ),
      { numRuns: EXPECTED_MATRIX_KEY_CHECKS },
    );
  });

  test("Task round-trips all matrix fields, derives descriptionText, and preserves omitted fields", async () => {
    const { executor, writer } = await openVault();
    const roundtripFields = fieldsWithLocalDisposition("Task", ["roundtrip"]);
    let counter = 0;

    await fc.assert(
      fc.asyncProperty(
        safeTitleArb,
        markdownBodyArb,
        fc.constantFrom(...TASK_PRIORITIES.values),
        fc.constantFrom(...TASK_SCHEDULE_SLOTS.values),
        fc.constantFrom(...TASK_RECURRENCE_MODES.values),
        fc.constantFrom(...TASK_SOURCE_KINDS.values),
        isoDateArb,
        safeTokenArb,
        isoTimestampArb,
        isoTimestampArb,
        async (
          title,
          descriptionMarkdown,
          priority,
          scheduledSlot,
          recurrenceMode,
          sourceKind,
          dateStr,
          tag,
          createdAt,
          updatedAt,
        ) => {
          counter += 1;
          const id = `tsk_pbt_${counter}`;
          const input = {
            id,
            spaceId: "spc_tsk",
            projectId: "prj_1",
            milestoneId: "mls_1",
            parentTaskId: "tsk_parent",
            orderKey: "a0",
            title,
            descriptionMarkdown,
            statusId: "todo",
            priority,
            assigneeId: "usr_a",
            estimate: 2,
            scheduledDate: dateStr,
            scheduledEndDate: dateStr,
            scheduledSlot,
            scheduledStartMin: 540,
            durationMin: 45,
            dueDate: dateStr,
            dueTimeMin: 600,
            timezone: "UTC",
            recurrenceRule: "daily",
            recurrenceMode,
            sourceKind,
            properties: { sprint: counter },
            tags: [tag],
            completedAt: null,
            canceledAt: null,
            trashedAt: null,
            createdAt,
            updatedAt,
          };
          await writer.upsertTask(input);
          const raw = await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Task, id);
          assertPersistedKeysMatchMatrix("Task", raw);
          const normalized = normalizeLocalVaultTask(raw);
          expect(normalized).not.toBeNull();
          for (const field of roundtripFields) {
            expect(Reflect.get(normalized!, field), `Task.${field}`).toEqual(
              Reflect.get(input, field),
            );
          }
          expect(normalized?.descriptionText).toBe(stripMarkdownToPlainText(descriptionMarkdown));

          await writer.upsertTask({ id, spaceId: "spc_tsk", title: `${title}-2`, updatedAt });
          const patched = normalizeLocalVaultTask(
            await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.Task, id),
          );
          expect(patched?.title).toBe(`${title}-2`);
          expect(patched?.milestoneId).toBe(asProjectMilestoneId("mls_1"));
          expect(patched?.recurrenceRule).toBe("daily");
          expect(patched?.scheduledSlot).toBe(scheduledSlot);
        },
      ),
      { numRuns: EXPECTED_MATRIX_KEY_CHECKS },
    );
  });

  test("EntityLink round-trips all matrix fields and persists exact key set", async () => {
    const { executor, writer } = await openVault();
    const roundtripFields = fieldsWithLocalDisposition("EntityLink", ["roundtrip"]);
    let counter = 0;

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ENTITY_LINK_RELATION_KINDS.values),
        fc.constantFrom(...ENTITY_LINK_REANCHOR_STATUSES.values),
        safeTitleArb,
        isoTimestampArb,
        isoTimestampArb,
        async (relationKind, reanchorStatus, quote, createdAt, updatedAt) => {
          counter += 1;
          const id = `lnk_pbt_${counter}`;
          const anchor = {
            anchorText: "anchor",
            contextSnippet: "ctx",
            lineNumber: 3,
            blockKey: "blk_1",
            nodeId: "nod_1",
            quote,
          };
          const input = {
            id,
            srcType: CORE_ENTITY_TYPES.byKey.Document,
            srcId: `doc_${counter}`,
            srcSpaceId: "spc_src",
            dstType: CORE_ENTITY_TYPES.byKey.Task,
            dstId: `tsk_${counter}`,
            dstSpaceId: "spc_dst",
            relationKind,
            anchor,
            reanchorStatus,
            createdAt,
            updatedAt,
          };
          await writer.upsertEntityLink(input);
          const raw = await readRawDataJson(executor, CORE_ENTITY_TYPES.byKey.EntityLink, id);
          assertPersistedKeysMatchMatrix("EntityLink", raw);
          const normalized = normalizeLocalVaultLink(raw);
          expect(normalized).not.toBeNull();
          for (const field of roundtripFields) {
            expect(Reflect.get(normalized!, field), `EntityLink.${field}`).toEqual(
              Reflect.get(input, field),
            );
          }
        },
      ),
      { numRuns: EXPECTED_MATRIX_KEY_CHECKS },
    );
  });

  test("corrupt and non-object JSON in SQLite explicitly rejects fail-closed", async () => {
    const { executor, writer } = await openVault();
    await writer.upsertDocument({
      id: "doc_corrupt",
      spaceId: "spc_1",
      kind: "article",
      title: "Valid Doc",
    });

    const cases: readonly { readonly payload: string; readonly reason: LocalVaultCorruptEntityReason }[] = [
      { payload: "{broken-json", reason: "json_parse_failed" },
      { payload: "[]", reason: "non_object_json" },
      { payload: "123", reason: "non_object_json" },
      { payload: "null", reason: "non_object_json" },
      { payload: "\"plain-string\"", reason: "non_object_json" },
    ];

    for (const item of cases) {
      await executor.run(
        "UPDATE local_replica_entities SET data_json = ? WHERE entity_key = 'document:doc_corrupt'",
        [item.payload],
      );
      let caught: unknown = null;
      try {
        await writer.upsertDocument({
          id: "doc_corrupt",
          spaceId: "spc_1",
          kind: "article",
          title: "Should Reject",
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(LocalVaultCorruptEntityError);
      expect((caught as LocalVaultCorruptEntityError).reason).toBe(item.reason);
    }
  });
});
