import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import type { InlineMigrationJournalEntry } from "../packages/db/src/migrations-inline.ts";
import { resolveCiRatchetBaseRefFromEnv } from "./check-ratchet-lock.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DRIZZLE_DIR = "packages/db/drizzle";
const JOURNAL_REL_PATH = `${DRIZZLE_DIR}/meta/_journal.json`;
const INLINE_MIGRATIONS_REL_PATH = "packages/db/src/migrations-inline.ts";
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const FROZEN_DRIZZLE_BASELINE_HASHES: Readonly<Record<string, string>> = {
  "packages/db/drizzle/0000_enterprise_kernel.sql":
    "10e80cb4db86725fbe6d41c7d2e5552b21683b71e657edc3c903a8641b804f4d",
  "packages/db/drizzle/0001_fts5.sql":
    "90f8f82bf80017c14b69c95e5eebaeed9431089600cbdebfb5d5e77f0be33919",
  "packages/db/drizzle/0002_index_jobs.sql":
    "59063890d74e013c2a2010b247f4869acd9a47f31795c5329d9d9922a0b689cb",
  "packages/db/drizzle/meta/0000_snapshot.json":
    "46010c3df3c5b154846acb79277529cf657b195fce7b0a72f4a401c17f9fef93",
};

export type DrizzleJournalEntry = InlineMigrationJournalEntry;

export interface DrizzleJournalFile {
  readonly version: string;
  readonly dialect: string;
  readonly entries: readonly DrizzleJournalEntry[];
}

export const FROZEN_JOURNAL_ENTRIES: readonly DrizzleJournalEntry[] = [
  {
    idx: 0,
    version: "6",
    when: 1796317623251,
    tag: "0000_enterprise_kernel",
    breakpoints: true,
  },
  {
    idx: 1,
    version: "6",
    when: 1796317624251,
    tag: "0001_fts5",
    breakpoints: true,
  },
  {
    idx: 2,
    version: "6",
    when: 1797835800000,
    tag: "0002_index_jobs",
    breakpoints: true,
  },
];

export interface DrizzleUpgradeProbeResult {
  readonly errors: readonly string[];
  readonly appliedTags: readonly string[];
  readonly foreignKeyViolations: number;
  readonly integrityCheck: string;
  readonly preservedRows: Readonly<Record<string, number>>;
}

export interface DrizzleImmutabilityAuditOptions {
  readonly baseRef?: string | undefined;
  readonly verifyUpgrade?: boolean | undefined;
}

export interface DrizzleImmutabilityAuditResult {
  readonly errors: readonly string[];
  readonly latestJournalIdx: number;
  readonly upgradeVerified: boolean;
  readonly upgradeResult?: DrizzleUpgradeProbeResult | undefined;
}

function sha256Buffer(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidJournalEntry(raw: unknown): raw is DrizzleJournalEntry {
  if (!isPlainObject(raw)) return false;
  return (
    typeof raw.idx === "number" &&
    Number.isInteger(raw.idx) &&
    raw.idx >= 0 &&
    typeof raw.version === "string" &&
    raw.version.length > 0 &&
    typeof raw.when === "number" &&
    Number.isFinite(raw.when) &&
    typeof raw.tag === "string" &&
    SAFE_TAG_RE.test(raw.tag) &&
    typeof raw.breakpoints === "boolean"
  );
}

function parseJournalJson(
  rawText: string,
  label: string,
): { readonly ok: true; readonly journal: DrizzleJournalFile } | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return {
      ok: false,
      error: `${label} is invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: `${label} must be a JSON object` };
  }
  if (parsed.version !== "7") {
    return { ok: false, error: `${label} version must be "7", got ${JSON.stringify(parsed.version)}` };
  }
  if (parsed.dialect !== "sqlite") {
    return { ok: false, error: `${label} dialect must be "sqlite", got ${JSON.stringify(parsed.dialect)}` };
  }
  if (!Array.isArray(parsed.entries) || !parsed.entries.every(isValidJournalEntry)) {
    return { ok: false, error: `${label} entries must be valid Drizzle journal objects` };
  }
  return {
    ok: true,
    journal: {
      version: "7",
      dialect: "sqlite",
      entries: parsed.entries,
    },
  };
}

function entriesEqual(a: DrizzleJournalEntry, b: DrizzleJournalEntry): boolean {
  return (
    a.idx === b.idx &&
    a.version === b.version &&
    a.when === b.when &&
    a.tag === b.tag &&
    a.breakpoints === b.breakpoints
  );
}

function checkFrozenBaselineHashes(repoRoot: string, errors: string[]): void {
  for (const [relPath, expectedHash] of Object.entries(FROZEN_DRIZZLE_BASELINE_HASHES)) {
    const absPath = resolve(repoRoot, relPath);
    if (!existsSync(absPath)) {
      errors.push(`Frozen Drizzle baseline file missing: ${relPath}`);
      continue;
    }
    const actualHash = sha256Buffer(readFileSync(absPath));
    if (actualHash !== expectedHash) {
      errors.push(
        `Frozen Drizzle baseline file modified: ${relPath} (expected ${expectedHash}, got ${actualHash})`,
      );
    }
  }
}

function validateJournalEntries(
  repoRoot: string,
  journal: DrizzleJournalFile,
  errors: string[],
): void {
  if (journal.entries.length < FROZEN_JOURNAL_ENTRIES.length) {
    errors.push(
      `${JOURNAL_REL_PATH} has fewer entries (${journal.entries.length}) than frozen baseline (${FROZEN_JOURNAL_ENTRIES.length})`,
    );
    return;
  }
  for (let i = 0; i < FROZEN_JOURNAL_ENTRIES.length; i += 1) {
    const expected = FROZEN_JOURNAL_ENTRIES[i];
    const actual = journal.entries[i];
    if (!expected || !actual) continue;
    if (!entriesEqual(actual, expected)) {
      errors.push(
        `${JOURNAL_REL_PATH} frozen entry idx ${expected.idx} was modified (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
      );
    }
  }
  const seenTags = new Set<string>();
  let prevWhen = -Infinity;
  for (let i = 0; i < journal.entries.length; i += 1) {
    const entry = journal.entries[i];
    if (!entry) continue;
    if (entry.idx !== i) {
      errors.push(`${JOURNAL_REL_PATH} entry at index ${i} must have idx ${i}, got ${entry.idx}`);
    }
    if (seenTags.has(entry.tag)) {
      errors.push(`${JOURNAL_REL_PATH} contains duplicate migration tag "${entry.tag}"`);
    }
    seenTags.add(entry.tag);
    if (entry.when < prevWhen) {
      errors.push(
        `${JOURNAL_REL_PATH} entry "${entry.tag}" has non-monotonic "when" (${entry.when} < ${prevWhen})`,
      );
    }
    prevWhen = entry.when;
    const sqlRel = `${DRIZZLE_DIR}/${entry.tag}.sql`;
    const sqlAbs = resolve(repoRoot, sqlRel);
    if (!existsSync(sqlAbs)) {
      errors.push(`Missing Drizzle migration SQL file referenced by journal: ${sqlRel}`);
    } else if (readFileSync(sqlAbs, "utf8").trim().length === 0) {
      errors.push(`Drizzle migration SQL file is empty: ${sqlRel}`);
    }
  }
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function extractSqlByTagMap(
  source: string,
  fileLabel: string,
): { readonly ok: true; readonly map: Readonly<Record<string, string>> } | { readonly ok: false; readonly error: string } {
  const sf = ts.createSourceFile(fileLabel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let objLiteral: ts.ObjectLiteralExpression | null = null;
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "SQL_BY_TAG" &&
      node.initializer
    ) {
      const unwrapped = unwrapExpression(node.initializer);
      if (ts.isObjectLiteralExpression(unwrapped)) {
        objLiteral = unwrapped;
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!objLiteral) {
    return { ok: false, error: `Could not locate SQL_BY_TAG object literal in ${fileLabel}` };
  }
  const map: Record<string, string> = {};
  for (const prop of (objLiteral as ts.ObjectLiteralExpression).properties) {
    if (!ts.isPropertyAssignment(prop)) {
      return { ok: false, error: `Unsupported SQL_BY_TAG entry kind in ${fileLabel}` };
    }
    const key =
      ts.isStringLiteral(prop.name) || ts.isIdentifier(prop.name) ? prop.name.text : null;
    if (!key) {
      return { ok: false, error: `Unsupported SQL_BY_TAG key syntax in ${fileLabel}` };
    }
    const init = prop.initializer;
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
      map[key] = init.text;
    } else {
      return {
        ok: false,
        error: `SQL_BY_TAG["${key}"] in ${fileLabel} must be a static string literal`,
      };
    }
  }
  return { ok: true, map };
}

function checkInlineMigrationsParity(
  repoRoot: string,
  diskJournal: DrizzleJournalFile,
  errors: string[],
): void {
  const inlineAbs = resolve(repoRoot, INLINE_MIGRATIONS_REL_PATH);
  if (!existsSync(inlineAbs)) {
    errors.push(`Missing inline migration file: ${INLINE_MIGRATIONS_REL_PATH}`);
    return;
  }
  const source = readFileSync(inlineAbs, "utf8");
  const match =
    /export const INLINE_MIGRATION_JOURNAL:\s*InlineMigrationJournal\s*=\s*(\{[\s\S]*?\})\s*as const;/.exec(
      source,
    );
  if (!match?.[1]) {
    errors.push(`Could not locate INLINE_MIGRATION_JOURNAL in ${INLINE_MIGRATIONS_REL_PATH}`);
  } else {
    const parsed = parseJournalJson(
      match[1],
      `${INLINE_MIGRATIONS_REL_PATH}:INLINE_MIGRATION_JOURNAL`,
    );
    if (!parsed.ok) {
      errors.push(parsed.error);
    } else if (JSON.stringify(parsed.journal) !== JSON.stringify(diskJournal)) {
      errors.push(
        `INLINE_MIGRATION_JOURNAL in ${INLINE_MIGRATIONS_REL_PATH} does not match ${JOURNAL_REL_PATH}`,
      );
    }
  }

  const parsedSqlMap = extractSqlByTagMap(source, INLINE_MIGRATIONS_REL_PATH);
  if (!parsedSqlMap.ok) {
    errors.push(parsedSqlMap.error);
    return;
  }
  const sqlByTag = parsedSqlMap.map;
  const journalTags = new Set(diskJournal.entries.map((entry) => entry.tag));
  for (const tag of Object.keys(sqlByTag)) {
    if (!journalTags.has(tag)) {
      errors.push(
        `SQL_BY_TAG in ${INLINE_MIGRATIONS_REL_PATH} contains orphan tag "${tag}" absent from ${JOURNAL_REL_PATH}`,
      );
    }
  }
  for (const entry of diskJournal.entries) {
    const inlineSql = sqlByTag[entry.tag];
    if (inlineSql === undefined) {
      errors.push(
        `SQL_BY_TAG in ${INLINE_MIGRATIONS_REL_PATH} is missing migration tag "${entry.tag}"`,
      );
      continue;
    }
    const diskSqlRel = `${DRIZZLE_DIR}/${entry.tag}.sql`;
    const diskSqlAbs = resolve(repoRoot, diskSqlRel);
    if (!existsSync(diskSqlAbs)) continue;
    const diskSql = readFileSync(diskSqlAbs, "utf8");
    if (inlineSql !== diskSql) {
      errors.push(
        `SQL_BY_TAG["${entry.tag}"] in ${INLINE_MIGRATIONS_REL_PATH} does not match ${diskSqlRel} (expected sha256 ${sha256Text(diskSql)}, got ${sha256Text(inlineSql)})`,
      );
    }
  }
}

function runGit(repoRoot: string, args: readonly string[]): { readonly status: number; readonly stdout: string } {
  const res = spawnSync("git", [...args], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: res.status ?? 1, stdout: res.stdout ?? "" };
}

function checkAgainstBaseRef(
  repoRoot: string,
  baseRef: string,
  headJournal: DrizzleJournalFile,
  errors: string[],
): void {
  const verifyRef = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", baseRef]);
  if (verifyRef.status !== 0) {
    errors.push(`Invalid Drizzle immutability base ref: ${baseRef}`);
    return;
  }

  const baseFilesRes = runGit(repoRoot, [
    "ls-tree",
    "-r",
    "--name-only",
    baseRef,
    "--",
    DRIZZLE_DIR,
  ]);
  if (baseFilesRes.status !== 0) {
    errors.push(`Failed to inspect ${DRIZZLE_DIR} at base ref ${baseRef}`);
    return;
  }

  const baseFiles = baseFilesRes.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (rel) =>
        /^packages\/db\/drizzle\/[^/]+\.sql$/.test(rel) ||
        /^packages\/db\/drizzle\/meta\/[^/]+_snapshot\.json$/.test(rel),
    );

  for (const rel of baseFiles) {
    const baseBlob = spawnSync("git", ["show", `${baseRef}:${rel}`], {
      cwd: repoRoot,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (baseBlob.status !== 0) continue;
    const workPath = resolve(repoRoot, rel);
    if (!existsSync(workPath)) {
      errors.push(`Committed Drizzle migration/snapshot deleted relative to ${baseRef}: ${rel}`);
      continue;
    }
    const baseHash = sha256Buffer(baseBlob.stdout);
    const workHash = sha256Buffer(readFileSync(workPath));
    if (baseHash !== workHash) {
      errors.push(`Committed Drizzle migration/snapshot modified relative to ${baseRef}: ${rel}`);
    }
  }

  const baseJournalRes = runGit(repoRoot, ["show", `${baseRef}:${JOURNAL_REL_PATH}`]);
  if (baseJournalRes.status === 0 && baseJournalRes.stdout.trim().length > 0) {
    const parsedBase = parseJournalJson(baseJournalRes.stdout, `${baseRef}:${JOURNAL_REL_PATH}`);
    if (!parsedBase.ok) {
      errors.push(parsedBase.error);
      return;
    }
    if (headJournal.entries.length < parsedBase.journal.entries.length) {
      errors.push(
        `${JOURNAL_REL_PATH} removed committed entries relative to ${baseRef} (${headJournal.entries.length} < ${parsedBase.journal.entries.length})`,
      );
      return;
    }
    for (let i = 0; i < parsedBase.journal.entries.length; i += 1) {
      const baseEntry = parsedBase.journal.entries[i];
      const headEntry = headJournal.entries[i];
      if (!baseEntry || !headEntry) continue;
      if (!entriesEqual(headEntry, baseEntry)) {
        errors.push(
          `${JOURNAL_REL_PATH} entry idx ${baseEntry.idx} changed relative to ${baseRef}`,
        );
      }
    }
  }
}

function seedBaselineFixtures(db: Database): Readonly<Record<string, number>> {
  const now = "2026-12-21T00:00:00.000Z";
  db.exec("BEGIN");
  db.query(
    `INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("ws_probe", "probe", "Probe Workspace", "usr_probe", now, now);
  db.query(
    `INSERT INTO spaces (id, workspace_id, slug, name, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("spc_probe", "ws_probe", "general", "General", 0, now, now);
  db.query(
    `INSERT INTO object_types (workspace_id, type_id, name, plural_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("ws_probe", "document", "Document", "Documents", now, now);
  db.query(
    `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("doc_probe", "document", "ws_probe", "spc_probe", "Seed Document", "Summary", now, now);
  db.query(
    `INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, content_markdown, content_text, excerpt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "doc_probe",
    "ws_probe",
    "spc_probe",
    "outline",
    "Seed Document",
    "seed-document",
    "- Seed node",
    "Seed node",
    "Seed node",
    now,
    now,
  );
  db.query(
    `INSERT INTO outline_nodes (id, document_id, order_key, content_markdown, content_text, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("nod_probe", "doc_probe", "a0", "Seed node", "Seed node", now, now);
  db.query(
    `INSERT INTO blobs (id, workspace_id, lifecycle, mime_type, byte_size, sha256, storage_key, filename, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "att_probe",
    "ws_probe",
    "live",
    "text/plain",
    4,
    "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "ws_probe/att_probe.txt",
    "probe.txt",
    now,
    now,
  );
  db.query(
    `INSERT INTO object_blobs (id, workspace_id, space_id, object_type, object_id, blob_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run("eat_probe", "ws_probe", "spc_probe", "document", "doc_probe", "att_probe", now);
  db.query(
    `INSERT INTO search_fts (entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id, entity_subtype, title, body, tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "document:doc_probe",
    "ws_probe",
    "document",
    "doc_probe",
    "doc_probe",
    "spc_probe",
    "outline",
    "Seed Document",
    "Seed node",
    "seed document node",
  );
  db.exec("COMMIT");

  return {
    workspaces: 1,
    spaces: 1,
    object_types: 1,
    objects: 1,
    documents: 1,
    outline_nodes: 1,
    blobs: 1,
    object_blobs: 1,
    search_fts: 1,
  };
}

function execMigrationSql(db: Database, sqlText: string): void {
  for (const statement of sqlText.split(STATEMENT_BREAKPOINT)) {
    if (statement.trim().length > 0) {
      db.exec(statement);
    }
  }
}

export function verifyDrizzleIncrementalUpgrade(repoRoot: string): DrizzleUpgradeProbeResult {
  const errors: string[] = [];
  const appliedTags: string[] = [];
  const journalPath = resolve(repoRoot, JOURNAL_REL_PATH);
  if (!existsSync(journalPath)) {
    return {
      errors: [`Missing ${JOURNAL_REL_PATH}`],
      appliedTags,
      foreignKeyViolations: -1,
      integrityCheck: "missing",
      preservedRows: {},
    };
  }
  const parsed = parseJournalJson(readFileSync(journalPath, "utf8"), JOURNAL_REL_PATH);
  if (!parsed.ok) {
    return {
      errors: [parsed.error],
      appliedTags,
      foreignKeyViolations: -1,
      integrityCheck: "invalid_journal",
      preservedRows: {},
    };
  }

  const db = new Database(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(
      `CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at numeric
      );`,
    );

    const insertMig = db.prepare(
      `INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)`,
    );
    try {
      for (const baseline of FROZEN_JOURNAL_ENTRIES) {
        const sqlText = readFileSync(resolve(repoRoot, `${DRIZZLE_DIR}/${baseline.tag}.sql`), "utf8");
        execMigrationSql(db, sqlText);
        insertMig.run(sha256Text(sqlText), baseline.when);
      }
      const expectedRows = seedBaselineFixtures(db);

      const pending = parsed.journal.entries.slice(FROZEN_JOURNAL_ENTRIES.length);
      if (pending.length > 0) {
        db.exec("BEGIN");
        try {
          for (const entry of pending) {
            const sqlText = readFileSync(resolve(repoRoot, `${DRIZZLE_DIR}/${entry.tag}.sql`), "utf8");
            execMigrationSql(db, sqlText);
            insertMig.run(sha256Text(sqlText), entry.when);
            appliedTags.push(entry.tag);
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      }

      const fkRows = db.query("PRAGMA foreign_key_check;").all();
      if (fkRows.length > 0) {
        errors.push(`PRAGMA foreign_key_check reported ${fkRows.length} violation(s) after upgrade`);
      }
      const integrityRow = db.query<{ readonly integrity_check: string }, []>(
        "PRAGMA integrity_check;",
      ).get();
      const integrityCheck = integrityRow?.integrity_check ?? "unknown";
      if (integrityCheck !== "ok") {
        errors.push(`PRAGMA integrity_check failed after upgrade: ${integrityCheck}`);
      }

      const preservedRows: Record<string, number> = {};
      for (const [table, expectedCount] of Object.entries(expectedRows)) {
        const countRow = db
          .query<{ readonly cnt: number }, []>(`SELECT COUNT(*) AS cnt FROM "${table}";`)
          .get();
        const actualCount = countRow?.cnt ?? 0;
        preservedRows[table] = actualCount;
        if (actualCount !== expectedCount) {
          errors.push(
            `Seeded baseline table "${table}" row count changed after upgrade (expected ${expectedCount}, got ${actualCount})`,
          );
        }
      }

      return {
        errors,
        appliedTags,
        foreignKeyViolations: fkRows.length,
        integrityCheck,
        preservedRows,
      };
    } finally {
      insertMig.finalize();
    }
  } catch (err) {
    return {
      errors: [
        ...errors,
        `Drizzle incremental upgrade probe threw: ${err instanceof Error ? err.message : String(err)}`,
      ],
      appliedTags,
      foreignKeyViolations: -1,
      integrityCheck: "error",
      preservedRows: {},
    };
  } finally {
    db.close();
  }
}

export function auditDrizzleImmutability(
  repoRoot: string,
  options: DrizzleImmutabilityAuditOptions = {},
): DrizzleImmutabilityAuditResult {
  const errors: string[] = [];
  checkFrozenBaselineHashes(repoRoot, errors);

  const journalAbs = resolve(repoRoot, JOURNAL_REL_PATH);
  let latestJournalIdx = -1;
  let diskJournal: DrizzleJournalFile | null = null;
  if (!existsSync(journalAbs)) {
    errors.push(`Missing Drizzle journal file: ${JOURNAL_REL_PATH}`);
  } else {
    const parsed = parseJournalJson(readFileSync(journalAbs, "utf8"), JOURNAL_REL_PATH);
    if (!parsed.ok) {
      errors.push(parsed.error);
    } else {
      diskJournal = parsed.journal;
      latestJournalIdx = parsed.journal.entries.at(-1)?.idx ?? -1;
      validateJournalEntries(repoRoot, parsed.journal, errors);
      checkInlineMigrationsParity(repoRoot, parsed.journal, errors);
    }
  }

  if (options.baseRef && diskJournal) {
    checkAgainstBaseRef(repoRoot, options.baseRef, diskJournal, errors);
  }

  let upgradeVerified = false;
  let upgradeResult: DrizzleUpgradeProbeResult | undefined;
  if (options.verifyUpgrade && errors.length === 0) {
    upgradeResult = verifyDrizzleIncrementalUpgrade(repoRoot);
    if (upgradeResult.errors.length > 0) {
      errors.push(...upgradeResult.errors);
    } else {
      upgradeVerified = true;
    }
  }

  return {
    errors,
    latestJournalIdx,
    upgradeVerified,
    ...(upgradeResult ? { upgradeResult } : {}),
  };
}

function resolveCliOptions(args: readonly string[]):
  | { readonly ok: true; readonly baseRef?: string | undefined; readonly ciAuto: boolean }
  | { readonly ok: false; readonly error: string } {
  let baseRef: string | undefined;
  let ciAuto = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === "--ci-auto") {
      ciAuto = true;
    } else if (arg === "--base-ref") {
      const nextArg = args[i + 1];
      if (nextArg === undefined || nextArg.trim().length === 0) {
        return { ok: false, error: "--base-ref requires a non-empty git ref" };
      }
      baseRef = nextArg.trim();
      i += 1;
    } else if (arg.startsWith("--base-ref=")) {
      const value = arg.slice("--base-ref=".length).trim();
      if (value.length === 0) {
        return { ok: false, error: "--base-ref= requires a non-empty git ref" };
      }
      baseRef = value;
    }
  }
  return { ok: true, baseRef, ciAuto };
}

function main(): void {
  const cli = resolveCliOptions(process.argv.slice(2));
  if (!cli.ok) {
    console.error(`[check:drizzle-immutability] ${cli.error}`);
    process.exit(1);
  }
  let baseRef = cli.baseRef;
  if (!baseRef && cli.ciAuto) {
    const resolved = resolveCiRatchetBaseRefFromEnv(process.env, REPO_ROOT);
    if (!resolved.ok) {
      console.error(`[check:drizzle-immutability] ${resolved.error}`);
      process.exit(1);
    }
    if (resolved.baseRef) {
      baseRef = resolved.baseRef;
    }
  }
  const result = auditDrizzleImmutability(REPO_ROOT, {
    baseRef,
    verifyUpgrade: true,
  });
  if (result.errors.length > 0) {
    console.error("[check:drizzle-immutability] FAILED:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `[check:drizzle-immutability] OK (frozen baseline verified, latest idx=${result.latestJournalIdx}, upgrade probe OK${baseRef ? `, baseRef=${baseRef}` : ""})`,
  );
}

if (import.meta.main) {
  main();
}
