import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import {
  INLINE_MIGRATION_JOURNAL,
  INLINE_MIGRATIONS,
} from "../../packages/db/src/migrations-inline.ts";

export interface MigrationJournalEntry {
  readonly idx: number;
  readonly version: string;
  readonly when: number;
  readonly tag: string;
  readonly breakpoints: boolean;
}

export interface MigrationJournal {
  readonly version: string;
  readonly dialect: string;
  readonly entries: readonly MigrationJournalEntry[];
}

/**
 * One migration as it ships: the journal tag plus the SHA-256 of the exact SQL bytes that the
 * sidecar binary embeds. `__drizzle_migrations.hash` stores this digest, so it is the only stable
 * identity shared by the packaged manifest and an applied database.
 */
export interface PackagedMigration {
  readonly idx: number;
  readonly tag: string;
  readonly when: number;
  readonly sqlSha256: string;
}

export interface PackagedMigrationManifest {
  readonly version: string;
  readonly dialect: string;
  readonly entries: readonly PackagedMigration[];
}

export interface AppliedMigrationRow {
  readonly hash: string;
  readonly createdAt: number;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function shortHash(hash: string): string {
  return `${hash.slice(0, 12)}…`;
}

interface MigrationJournalShape {
  readonly version: string;
  readonly dialect: string;
  readonly entries: readonly { readonly idx: number; readonly tag: string }[];
}

function assertJournalShape(journal: MigrationJournalShape): void {
  if (journal.dialect !== "sqlite") {
    throw new Error(`Packaged migration journal must be sqlite, got "${journal.dialect}"`);
  }
  const entries: readonly { readonly idx: number; readonly tag: string }[] = journal.entries;
  if (entries.length === 0) {
    throw new Error("Packaged migration journal has no entries");
  }
  const seenIdx = new Set<number>();
  const seenTags = new Set<string>();
  for (const entry of entries) {
    if (seenIdx.has(entry.idx)) {
      throw new Error(`Duplicate migration journal idx ${entry.idx} ("${entry.tag}")`);
    }
    if (seenTags.has(entry.tag)) {
      throw new Error(`Duplicate migration journal tag "${entry.tag}"`);
    }
    seenIdx.add(entry.idx);
    seenTags.add(entry.tag);
  }
}

/**
 * Builds the authoritative `(tag, sqlSha256)` manifest for exactly the journal order that ships.
 * Missing SQL for a journal entry fails closed, so a migration can never silently disappear.
 */
export function buildPackagedMigrationManifest(
  journal: MigrationJournal,
  sqlByTag: Readonly<Record<string, string>>,
): PackagedMigrationManifest {
  assertJournalShape(journal);
  const entries = journal.entries.map((entry): PackagedMigration => {
    const sql = sqlByTag[entry.tag];
    if (typeof sql !== "string") {
      throw new Error(`Migration journal lists "${entry.tag}" but no packaged SQL was found`);
    }
    return { idx: entry.idx, tag: entry.tag, when: entry.when, sqlSha256: sha256Hex(sql) };
  });
  return { version: journal.version, dialect: journal.dialect, entries };
}

function readSqlFiles(migrationsDir: string): ReadonlyMap<string, string> {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const tagged = new Map<string, string>();
  for (const file of files) {
    tagged.set(basename(file, ".sql"), readFileSync(join(migrationsDir, file), "utf8"));
  }
  return tagged;
}

/**
 * Reads `packages/db/drizzle/meta/_journal.json` plus every packaged `*.sql` file. The on-disk set
 * must be exactly the journal set: a dropped SQL file, a dropped journal entry that orphans its
 * SQL, or an unlisted migration fails closed.
 */
const MIGRATION_JOURNAL_SCHEMA: z.ZodType<MigrationJournal> = z.object({
  version: z.string(),
  dialect: z.string(),
  entries: z.array(
    z.object({
      idx: z.number(),
      version: z.string(),
      when: z.number(),
      tag: z.string(),
      breakpoints: z.boolean(),
    }),
  ),
});

export function loadPackagedMigrationManifestFromDisk(migrationsDir: string): PackagedMigrationManifest {
  const journalRaw = readFileSync(join(migrationsDir, "meta/_journal.json"), "utf8");
  const journal = MIGRATION_JOURNAL_SCHEMA.parse(JSON.parse(journalRaw));
  const sqlByTag = readSqlFiles(migrationsDir);
  const manifest = buildPackagedMigrationManifest(journal, Object.fromEntries(sqlByTag));

  const journalTags = new Set(manifest.entries.map((entry) => entry.tag));
  for (const tag of sqlByTag.keys()) {
    if (!journalTags.has(tag)) {
      throw new Error(`Packaged SQL "${tag}.sql" is not listed in meta/_journal.json`);
    }
  }
  return manifest;
}

/**
 * Reads the migrations compiled into the server bundle. The inline copy is what `$bunfs` executes;
 * it must hash-identically match both the disk packaging and `__drizzle_migrations`.
 */
export function loadInlinePackagedMigrationManifest(): PackagedMigrationManifest {
  const entries = INLINE_MIGRATIONS.map((migration): PackagedMigration => {
    const recomputed = sha256Hex(migration.sql);
    if (recomputed !== migration.hash) {
      throw new Error(
        `Inline migration "${migration.tag}" declares hash ${shortHash(migration.hash)} but its SQL hashes to ${shortHash(recomputed)}`,
      );
    }
    return {
      idx: migration.idx,
      tag: migration.tag,
      when: migration.when,
      sqlSha256: migration.hash,
    };
  });
  return {
    version: INLINE_MIGRATION_JOURNAL.version,
    dialect: INLINE_MIGRATION_JOURNAL.dialect,
    entries,
  };
}

export function assertMigrationManifestsEqual(
  expected: PackagedMigrationManifest,
  actual: PackagedMigrationManifest,
  expectedLabel = "disk",
  actualLabel = "inline",
): void {
  if (expected.version !== actual.version || expected.dialect !== actual.dialect) {
    throw new Error(
      `${expectedLabel} migration journal header ${expected.version}/${expected.dialect} != ${actualLabel} ${actual.version}/${actual.dialect}`,
    );
  }
  if (expected.entries.length !== actual.entries.length) {
    throw new Error(
      `${expectedLabel} packages ${expected.entries.length} migrations but ${actualLabel} packages ${actual.entries.length}`,
    );
  }
  for (const [index, left] of expected.entries.entries()) {
    const right = actual.entries[index]!;
    if (
      left.idx !== right.idx ||
      left.tag !== right.tag ||
      left.when !== right.when ||
      left.sqlSha256 !== right.sqlSha256
    ) {
      throw new Error(
        `${expectedLabel} migration #${index} (${left.tag} @${left.when} ${shortHash(left.sqlSha256)}) ` +
          `!= ${actualLabel} (${right.tag} @${right.when} ${shortHash(right.sqlSha256)})`,
      );
    }
  }
}

function describeMigrationMismatch(
  manifest: PackagedMigrationManifest,
  missing: readonly PackagedMigration[],
  unexpected: readonly AppliedMigrationRow[],
  timestampMismatch: readonly { readonly entry: PackagedMigration; readonly found: number }[],
  duplicateRows: boolean,
  actualCount: number,
): string {
  const lines = [
    `Applied migrations do not match the packaged manifest (expected ${manifest.entries.length}, found ${actualCount})`,
  ];
  if (missing.length > 0) {
    lines.push(`missing: ${missing.map((e) => `${e.tag}@${e.when}:${shortHash(e.sqlSha256)}`).join(", ")}`);
  }
  if (unexpected.length > 0) {
    lines.push(`unexpected: ${unexpected.map((row) => shortHash(row.hash)).join(", ")}`);
  }
  if (timestampMismatch.length > 0) {
    lines.push(
      `timestamp mismatch: ${timestampMismatch
        .map(({ entry, found }) => `${entry.tag} expected ${entry.when} found ${found}`)
        .join(", ")}`,
    );
  }
  if (duplicateRows) {
    lines.push("duplicate applied migration hashes");
  }
  return lines.join("\n  ");
}

/**
 * Proves a database's `__drizzle_migrations` rows are the packaged manifest, entry by entry:
 * every packaged digest exists exactly once at its journal `when`, with no extra or unknown rows.
 */
export function verifyAppliedMigrations(
  manifest: PackagedMigrationManifest,
  rows: readonly AppliedMigrationRow[],
): readonly string[] {
  assertJournalShape({ version: manifest.version, dialect: manifest.dialect, entries: manifest.entries });
  const expected = [...manifest.entries].sort((a, b) => a.when - b.when || a.idx - b.idx);
  const actual = rows
    .map((row) => ({ hash: row.hash.trim().toLowerCase(), createdAt: Number(row.createdAt) }))
    .sort((a, b) => a.createdAt - b.createdAt || a.hash.localeCompare(b.hash));

  const expectedHashes = new Set(expected.map((entry) => entry.sqlSha256));
  const actualByHash = new Map<string, AppliedMigrationRow>();
  for (const row of actual) {
    actualByHash.set(row.hash, row);
  }

  const missing = expected.filter((entry) => !actualByHash.has(entry.sqlSha256));
  const unexpected = actual.filter((row) => !expectedHashes.has(row.hash));
  const timestampMismatch = expected.flatMap((entry) => {
    const found = actualByHash.get(entry.sqlSha256);
    return found && found.createdAt !== entry.when ? [{ entry, found: found.createdAt }] : [];
  });
  const duplicateRows = actualByHash.size !== actual.length;

  if (missing.length > 0 || unexpected.length > 0 || timestampMismatch.length > 0 || duplicateRows) {
    throw new Error(
      describeMigrationMismatch(
        manifest,
        missing,
        unexpected,
        timestampMismatch,
        duplicateRows,
        actual.length,
      ),
    );
  }
  return expected.map((entry) => entry.tag);
}
