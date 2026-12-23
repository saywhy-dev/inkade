import { sha256Hex } from "@inkade/core/clipper-lite";
import { createKeyedMutex } from "@inkade/core/pure";
import {
  asWorkspaceId,
  ignoreExpectedError,
  isNonEmptyStringPure,
  isNonNegSafeIntPure,
  isPlainRecordPure,
  isStorageMigrationTerminalComplete,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  parseStorageMigrationRecord,
  serializeStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
  type StorageMigrationRecord,
} from "@inkade/core/worker-safe";
import {
  DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME,
  DESKTOP_WRITER_GENERATION_FILENAME,
  joinMirrorPath,
  MIRROR_JOURNAL_FILENAME,
  MIRROR_MANIFEST_FILENAME,
  type MirrorFileSystem,
  type ScheduledMarkdownMirrorController,
} from "../markdown-mirror.ts";
import type { MigrationCheckpoint, MigrationCheckpointStore } from "./types.ts";

export const DESKTOP_CHECKPOINT_FILENAME = "_inkade-migration-checkpoint.json";
export { DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME, DESKTOP_WRITER_GENERATION_FILENAME };

const V3_BACKUP_SUFFIX = ".v3-backup";
const V4_STAGING_SUFFIX = ".v4-staging";
const DEFAULT_TARGET_PROTOCOL_VERSION = 4;

export interface DesktopStorageMigrationFileSystem extends MirrorFileSystem {
  rename?(fromPath: string, toPath: string): Promise<void>;
}

export type DesktopStorageMigrationErrorCode =
  | "STALE_WRITER"
  | "CORRUPT_MIGRATION_RECORD"
  | "INVALID_CHECKPOINT"
  | "QUOTA_EXCEEDED"
  | "RECONCILIATION_FAILED"
  | "STRICT_VERIFY_FAILED"
  | "MIGRATION_STEP_FAILED";

export class DesktopStorageMigrationError extends Error {
  readonly code: DesktopStorageMigrationErrorCode;

  constructor(code: DesktopStorageMigrationErrorCode, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "DesktopStorageMigrationError";
    this.code = code;
  }
}

export type DesktopStorageMigrationStageHookEvent =
  | "after_prepare"
  | "after_copy"
  | "after_reconcile"
  | "after_commit_record"
  | "after_pointer_switch"
  | "after_verify"
  | "after_cleanup";

export interface RunDesktopStorageMigrationInput {
  readonly fs: DesktopStorageMigrationFileSystem;
  readonly targetDir: string;
  readonly checkpointStore?: MigrationCheckpointStore | undefined;
  readonly checkpointKey?: string | undefined;
  readonly mirrorController?: ScheduledMarkdownMirrorController<unknown> | undefined;
  readonly fromStorageVersion?: number | undefined;
  readonly toStorageVersion?: number | undefined;
  readonly toProtocolVersion?: number | undefined;
  readonly expectedWriterGeneration?: number | undefined;
  readonly withLock?: (<T>(fn: () => Promise<T>) => Promise<T>) | undefined;
  readonly onStage?: ((stage: DesktopStorageMigrationStageHookEvent) => Promise<void> | void) | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export interface DesktopStorageMigrationResult {
  readonly status: "migrated" | "resumed_completed" | "already_completed";
  readonly record: StorageMigrationRecord;
  readonly checkpoint: MigrationCheckpoint | null;
  readonly writerGeneration: number;
}

interface WriterGenerationDoc {
  readonly generation: number;
  readonly updatedAt: string;
}

const runWithDirMutex = createKeyedMutex();

function isQuotaLikeError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const record = err as { readonly name?: unknown; readonly code?: unknown; readonly message?: unknown };
  if (record.name === "QuotaExceededError" || record.name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return true;
  }
  if (record.code === "ENOSPC" || record.code === "SQLITE_FULL" || record.code === 22) {
    return true;
  }
  return (
    typeof record.message === "string" &&
    /ENOSPC|QuotaExceededError|no space left|disk full/i.test(record.message)
  );
}

async function readWriterGeneration(
  fs: DesktopStorageMigrationFileSystem,
  targetDir: string,
): Promise<number> {
  const raw = await fs.readFile(joinMirrorPath(targetDir, DESKTOP_WRITER_GENERATION_FILENAME));
  if (!raw) return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecordPure(parsed) && isNonNegSafeIntPure(parsed.generation)) {
      return parsed.generation;
    }
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
  }
  return 0;
}

async function writeWriterGeneration(
  fs: DesktopStorageMigrationFileSystem,
  targetDir: string,
  generation: number,
  nowIso: string,
): Promise<void> {
  const doc: WriterGenerationDoc = { generation, updatedAt: nowIso };
  await fs.writeFile(
    joinMirrorPath(targetDir, DESKTOP_WRITER_GENERATION_FILENAME),
    `${JSON.stringify(doc)}\n`,
  );
}

export async function assertDesktopStorageWriterCurrent(params: {
  readonly fs: DesktopStorageMigrationFileSystem;
  readonly targetDir: string;
  readonly expectedGeneration: number;
}): Promise<void> {
  const current = await readWriterGeneration(params.fs, params.targetDir);
  if (current !== params.expectedGeneration) {
    throw new DesktopStorageMigrationError(
      "STALE_WRITER",
      `Desktop storage writer generation ${params.expectedGeneration} is stale (current ${current})`,
    );
  }
}

function parseStringArray(raw: unknown, label: string): readonly string[] {
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === "string")) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Desktop checkpoint ${label} must be a string array`,
    );
  }
  return raw;
}

function parsePairArray(raw: unknown, label: string): readonly (readonly [string, string])[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Desktop checkpoint ${label} must be an array of string pairs`,
    );
  }
  const out: Array<readonly [string, string]> = [];
  for (const entry of raw) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string"
    ) {
      throw new DesktopStorageMigrationError(
        "INVALID_CHECKPOINT",
        `Desktop checkpoint ${label} contains invalid entry`,
      );
    }
    out.push([entry[0], entry[1]]);
  }
  return out;
}

function parseOptionalWrittenRanges(
  raw: unknown,
  label: string,
): MigrationCheckpoint["writtenRanges"] {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Desktop checkpoint ${label} writtenRanges must be an array`,
    );
  }
  const out: NonNullable<MigrationCheckpoint["writtenRanges"]>[number][] = [];
  for (const item of raw) {
    if (
      !isPlainRecordPure(item) ||
      !isNonEmptyStringPure(item.entityType) ||
      !isNonNegSafeIntPure(item.count) ||
      !(item.firstId === null || typeof item.firstId === "string") ||
      !(item.lastId === null || typeof item.lastId === "string")
    ) {
      throw new DesktopStorageMigrationError(
        "INVALID_CHECKPOINT",
        `Desktop checkpoint ${label} contains invalid writtenRange`,
      );
    }
    out.push({
      entityType: item.entityType as NonNullable<MigrationCheckpoint["writtenRanges"]>[number]["entityType"],
      count: item.count,
      firstId: item.firstId,
      lastId: item.lastId,
      ids: parseStringArray(item.ids, `${label}.writtenRanges.ids`),
    });
  }
  return out;
}

function parseCheckpointJson(raw: string | null, label: string): MigrationCheckpoint {
  if (!raw) {
    throw new DesktopStorageMigrationError("INVALID_CHECKPOINT", `Missing desktop checkpoint: ${label}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Corrupt desktop checkpoint JSON in ${label}`,
      err,
    );
  }
  if (!isPlainRecordPure(parsed)) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Desktop checkpoint ${label} must be a JSON object`,
    );
  }
  const mode = parsed.mode === "blank_remote" || parsed.mode === "merge_existing" ? parsed.mode : null;
  if (
    mode === null ||
    !isNonEmptyStringPure(parsed.clientId) ||
    !Number.isSafeInteger(parsed.nextClientSeq) ||
    Number(parsed.nextClientSeq) < 1
  ) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Desktop checkpoint ${label} failed structural validation`,
    );
  }
  const writtenRanges = parseOptionalWrittenRanges(parsed.writtenRanges, label);
  return {
    mode,
    clientId: parsed.clientId,
    targetWorkspaceId:
      typeof parsed.targetWorkspaceId === "string" ? asWorkspaceId(parsed.targetWorkspaceId) : null,
    idMapEntries: parsePairArray(parsed.idMapEntries, `${label}.idMapEntries`),
    redirectedDocumentEntries: parsePairArray(
      parsed.redirectedDocumentEntries,
      `${label}.redirectedDocumentEntries`,
    ),
    completedBlobSha256s: parseStringArray(
      parsed.completedBlobSha256s === undefined ? [] : parsed.completedBlobSha256s,
      `${label}.completedBlobSha256s`,
    ),
    completedMutationIds: parseStringArray(
      parsed.completedMutationIds,
      `${label}.completedMutationIds`,
    ),
    completedAttachmentIds: parseStringArray(
      parsed.completedAttachmentIds === undefined ? [] : parsed.completedAttachmentIds,
      `${label}.completedAttachmentIds`,
    ),
    skippedAttachmentIds: parseStringArray(
      parsed.skippedAttachmentIds === undefined ? [] : parsed.skippedAttachmentIds,
      `${label}.skippedAttachmentIds`,
    ),
    nextClientSeq: Number(parsed.nextClientSeq),
    ...(isPlainRecordPure(parsed.assignedTaskFields)
      ? {
          assignedTaskFields: parsed.assignedTaskFields as MigrationCheckpoint["assignedTaskFields"],
        }
      : {}),
    ...(Array.isArray(parsed.phaseProgress)
      ? { phaseProgress: parsed.phaseProgress as MigrationCheckpoint["phaseProgress"] }
      : {}),
    ...(writtenRanges !== undefined ? { writtenRanges } : {}),
    ...(parsed.blankTargetVerified === true ? { blankTargetVerified: true } : {}),
    ...(isNonNegSafeIntPure(parsed.storageVersion)
      ? { storageVersion: parsed.storageVersion }
      : {}),
    ...(isNonNegSafeIntPure(parsed.protocolVersion)
      ? { protocolVersion: parsed.protocolVersion }
      : {}),
  };
}

function validateStrictV4Checkpoint(
  cp: MigrationCheckpoint,
  toStorageVersion: number,
  toProtocolVersion: number,
): void {
  if (cp.storageVersion !== toStorageVersion || cp.protocolVersion !== toProtocolVersion) {
    throw new DesktopStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      `Checkpoint version mismatch after migration (storageVersion=${String(cp.storageVersion)}, protocolVersion=${String(cp.protocolVersion)})`,
    );
  }
  if (
    !isNonEmptyStringPure(cp.clientId) ||
    !Number.isSafeInteger(cp.nextClientSeq) ||
    cp.nextClientSeq < 1
  ) {
    throw new DesktopStorageMigrationError(
      "STRICT_VERIFY_FAILED",
      "Migrated desktop checkpoint has invalid clientId or nextClientSeq",
    );
  }
}

function validateManifestContent(raw: string | null): Readonly<Record<string, unknown>> | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Corrupt mirror manifest JSON", err);
  }
  if (!isPlainRecordPure(parsed) || !isPlainRecordPure(parsed.sha256ByDocId)) {
    throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Mirror manifest missing sha256ByDocId");
  }
  const expectedCount = Object.keys(parsed.sha256ByDocId).length;
  if (typeof parsed.documentCount === "number" && parsed.documentCount !== expectedCount) {
    throw new DesktopStorageMigrationError(
      "RECONCILIATION_FAILED",
      `Mirror manifest documentCount (${parsed.documentCount}) !== sha256ByDocId length (${expectedCount})`,
    );
  }
  return parsed;
}

function validateJournalContent(raw: string | null): void {
  if (raw === null) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Corrupt mirror journal JSON", err);
  }
  if (!isPlainRecordPure(parsed) || !isPlainRecordPure(parsed.files)) {
    throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Mirror journal missing files map");
  }
}

async function replaceFileAtomically(
  fs: DesktopStorageMigrationFileSystem,
  stagingPath: string,
  livePath: string,
  expectedContent: string,
): Promise<void> {
  if (typeof fs.rename === "function") {
    await fs.rename(stagingPath, livePath);
    return;
  }
  await fs.writeFile(livePath, expectedContent);
  const readBack = await fs.readFile(livePath);
  if (readBack === null || sha256Hex(readBack) !== sha256Hex(expectedContent)) {
    throw new DesktopStorageMigrationError(
      "MIGRATION_STEP_FAILED",
      `Atomic switch read-back SHA-256 mismatch for ${livePath}`,
    );
  }
}

async function unlinkBestEffort(
  fs: DesktopStorageMigrationFileSystem,
  filePath: string,
): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (err) {
    ignoreExpectedError(err, "cleanup_best_effort");
  }
}

async function writeRecord(
  fs: DesktopStorageMigrationFileSystem,
  recordPath: string,
  record: StorageMigrationRecord,
): Promise<void> {
  await fs.writeFile(recordPath, `${serializeStorageMigrationRecord(record)}\n`);
}

function withRecordPatch(
  base: StorageMigrationRecord,
  patch: Partial<StorageMigrationRecord>,
): StorageMigrationRecord {
  return { ...base, ...patch };
}

async function commitStagingToLive(params: {
  readonly fs: DesktopStorageMigrationFileSystem;
  readonly targetDir: string;
  readonly files: readonly string[];
  readonly checkpointStore?: MigrationCheckpointStore | undefined;
  readonly checkpointKey?: string | undefined;
}): Promise<void> {
  for (const name of params.files) {
    const stagingPath = joinMirrorPath(params.targetDir, `${name}${V4_STAGING_SUFFIX}`);
    const stagingContent = await params.fs.readFile(stagingPath);
    if (stagingContent !== null) {
      const livePath = joinMirrorPath(params.targetDir, name);
      await replaceFileAtomically(params.fs, stagingPath, livePath, stagingContent);
      if (name === DESKTOP_CHECKPOINT_FILENAME && params.checkpointStore && params.checkpointKey) {
        const parsedCp = parseCheckpointJson(stagingContent, livePath);
        await params.checkpointStore.save(params.checkpointKey, parsedCp);
      }
    }
  }
}

async function cleanupAuxFiles(
  fs: DesktopStorageMigrationFileSystem,
  targetDir: string,
  files: readonly string[],
  suffixes: readonly string[],
): Promise<void> {
  for (const name of files) {
    for (const suffix of suffixes) {
      await unlinkBestEffort(fs, joinMirrorPath(targetDir, `${name}${suffix}`));
    }
  }
}

async function verifyDesktopFilesStrictly(params: {
  readonly fs: DesktopStorageMigrationFileSystem;
  readonly targetDir: string;
  readonly toStorageVersion: number;
  readonly toProtocolVersion: number;
}): Promise<MigrationCheckpoint | null> {
  const checkpointPath = joinMirrorPath(params.targetDir, DESKTOP_CHECKPOINT_FILENAME);
  const cpRaw = await params.fs.readFile(checkpointPath);
  const cp = cpRaw !== null ? parseCheckpointJson(cpRaw, checkpointPath) : null;
  if (cp !== null) {
    validateStrictV4Checkpoint(cp, params.toStorageVersion, params.toProtocolVersion);
  }
  const manifestRaw = await params.fs.readFile(joinMirrorPath(params.targetDir, MIRROR_MANIFEST_FILENAME));
  validateManifestContent(manifestRaw);
  const journalRaw = await params.fs.readFile(joinMirrorPath(params.targetDir, MIRROR_JOURNAL_FILENAME));
  validateJournalContent(journalRaw);
  return cp;
}

interface DesktopMigrationContext {
  readonly input: RunDesktopStorageMigrationInput;
  readonly nowIso: () => string;
  readonly fromStorageVersion: number;
  readonly toStorageVersion: number;
  readonly toProtocolVersion: number;
  readonly trackedFiles: readonly string[];
  readonly recordPath: string;
}

interface DesktopStagedFiles {
  readonly sourceCp: MigrationCheckpoint | null;
  readonly manifestRaw: string | null;
  readonly journalRaw: string | null;
  readonly cpPath: string;
  readonly manifestPath: string;
  readonly journalPath: string;
  readonly checksums: Record<string, string>;
  readonly upgradedCheckpoint: MigrationCheckpoint | null;
}

function createInitialDesktopMigrationRecord(
  ctx: DesktopMigrationContext,
  startedAt: string,
): StorageMigrationRecord {
  return {
    schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
    surface: "desktop",
    fromStorageVersion: ctx.fromStorageVersion,
    toStorageVersion: ctx.toStorageVersion,
    fromNamespace: `desktop:v${ctx.fromStorageVersion}`,
    toNamespace: `desktop:v${ctx.toStorageVersion}`,
    phase: "preparing",
    startedAt,
    updatedAt: startedAt,
    committedAt: null,
    completedAt: null,
    checksums: {},
    counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
    clientIdHash: null,
    lastError: null,
  };
}

async function resumeDesktopStorageMigration(
  ctx: DesktopMigrationContext,
  existingRecord: StorageMigrationRecord,
  currentGeneration: number,
): Promise<DesktopStorageMigrationResult> {
  const { input, nowIso, toProtocolVersion, trackedFiles, recordPath } = ctx;
  let current = existingRecord;
  await commitStagingToLive({
    fs: input.fs,
    targetDir: input.targetDir,
    files: trackedFiles,
    checkpointStore: input.checkpointStore,
    checkpointKey: input.checkpointKey,
  });
  const liveCp = await verifyDesktopFilesStrictly({
    fs: input.fs,
    targetDir: input.targetDir,
    toStorageVersion: current.toStorageVersion,
    toProtocolVersion,
  });
  if (current.phase === "committed") {
    current = withRecordPatch(current, {
      phase: "verified",
      updatedAt: nowIso(),
      completedAt: null,
      lastError: null,
    });
    await writeRecord(input.fs, recordPath, current);
    await input.onStage?.("after_verify");
  }
  await cleanupAuxFiles(input.fs, input.targetDir, trackedFiles, [
    V3_BACKUP_SUFFIX,
    V4_STAGING_SUFFIX,
  ]);
  await input.onStage?.("after_cleanup");
  const completedAt = nowIso();
  current = withRecordPatch(current, {
    phase: "completed",
    updatedAt: completedAt,
    completedAt,
    lastError: null,
  });
  await writeRecord(input.fs, recordPath, current);
  return {
    status: "resumed_completed",
    record: current,
    checkpoint: liveCp,
    writerGeneration: currentGeneration,
  };
}

async function copyDesktopFilesToStaging(
  ctx: DesktopMigrationContext,
): Promise<DesktopStagedFiles> {
  const { input, toStorageVersion, toProtocolVersion } = ctx;
  const cpPath = joinMirrorPath(input.targetDir, DESKTOP_CHECKPOINT_FILENAME);
  const manifestPath = joinMirrorPath(input.targetDir, MIRROR_MANIFEST_FILENAME);
  const journalPath = joinMirrorPath(input.targetDir, MIRROR_JOURNAL_FILENAME);

  const cpRaw = await input.fs.readFile(cpPath);
  const storeCp =
    !cpRaw && input.checkpointStore && input.checkpointKey
      ? await input.checkpointStore.load(input.checkpointKey)
      : null;
  const sourceCpRaw = cpRaw ?? (storeCp ? JSON.stringify(storeCp) : null);
  const manifestRaw = await input.fs.readFile(manifestPath);
  const journalRaw = await input.fs.readFile(journalPath);

  if (sourceCpRaw === null && manifestRaw === null && journalRaw === null) {
    throw new DesktopStorageMigrationError(
      "INVALID_CHECKPOINT",
      `Missing desktop checkpoint and mirror files in ${input.targetDir}`,
    );
  }

  const sourceCp = sourceCpRaw !== null ? parseCheckpointJson(sourceCpRaw, cpPath) : null;
  if (sourceCpRaw !== null) await input.fs.writeFile(`${cpPath}${V3_BACKUP_SUFFIX}`, sourceCpRaw);
  if (manifestRaw !== null) await input.fs.writeFile(`${manifestPath}${V3_BACKUP_SUFFIX}`, manifestRaw);
  if (journalRaw !== null) await input.fs.writeFile(`${journalPath}${V3_BACKUP_SUFFIX}`, journalRaw);

  const checksums: Record<string, string> = {};
  let upgradedCheckpoint: MigrationCheckpoint | null = null;
  if (sourceCp !== null) {
    upgradedCheckpoint = {
      ...sourceCp,
      clientId: sourceCp.clientId,
      nextClientSeq: sourceCp.nextClientSeq,
      completedMutationIds: [...sourceCp.completedMutationIds],
      ...(sourceCp.writtenRanges !== undefined
        ? { writtenRanges: [...sourceCp.writtenRanges] }
        : {}),
      storageVersion: toStorageVersion,
      protocolVersion: toProtocolVersion,
    };
    const stagedCpJson = `${JSON.stringify(upgradedCheckpoint, null, 2)}\n`;
    await input.fs.writeFile(`${cpPath}${V4_STAGING_SUFFIX}`, stagedCpJson);
    checksums["checkpoint"] = sha256Hex(stagedCpJson);
  }
  if (manifestRaw !== null) {
    await input.fs.writeFile(`${manifestPath}${V4_STAGING_SUFFIX}`, manifestRaw);
    checksums["manifest"] = sha256Hex(manifestRaw);
  }
  if (journalRaw !== null) {
    await input.fs.writeFile(`${journalPath}${V4_STAGING_SUFFIX}`, journalRaw);
    checksums["journal"] = sha256Hex(journalRaw);
  }
  return { sourceCp, manifestRaw, journalRaw, cpPath, manifestPath, journalPath, checksums, upgradedCheckpoint };
}

async function reconcileDesktopStagedFiles(
  fs: DesktopStorageMigrationFileSystem,
  staged: DesktopStagedFiles,
): Promise<void> {
  const { sourceCp, manifestRaw, journalRaw, cpPath, manifestPath, journalPath, checksums } = staged;
  if (sourceCp !== null) {
    const readBackCpRaw = await fs.readFile(`${cpPath}${V4_STAGING_SUFFIX}`);
    if (readBackCpRaw === null || sha256Hex(readBackCpRaw) !== checksums["checkpoint"]) {
      throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Staged checkpoint SHA-256 mismatch");
    }
    const readBackCp = parseCheckpointJson(readBackCpRaw, `${cpPath}${V4_STAGING_SUFFIX}`);
    if (
      readBackCp.clientId !== sourceCp.clientId ||
      readBackCp.nextClientSeq !== sourceCp.nextClientSeq ||
      readBackCp.completedMutationIds.length !== sourceCp.completedMutationIds.length ||
      (readBackCp.writtenRanges?.length ?? 0) !== (sourceCp.writtenRanges?.length ?? 0)
    ) {
      throw new DesktopStorageMigrationError(
        "RECONCILIATION_FAILED",
        "Staged checkpoint lost clientId, nextClientSeq, completedMutationIds, or writtenRanges",
      );
    }
  }
  if (manifestRaw !== null) {
    const readBackManifest = await fs.readFile(`${manifestPath}${V4_STAGING_SUFFIX}`);
    if (readBackManifest === null || sha256Hex(readBackManifest) !== checksums["manifest"]) {
      throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Staged mirror manifest SHA-256 mismatch");
    }
    validateManifestContent(readBackManifest);
  }
  if (journalRaw !== null) {
    const readBackJournal = await fs.readFile(`${journalPath}${V4_STAGING_SUFFIX}`);
    if (readBackJournal === null || sha256Hex(readBackJournal) !== checksums["journal"]) {
      throw new DesktopStorageMigrationError("RECONCILIATION_FAILED", "Staged mirror journal SHA-256 mismatch");
    }
    validateJournalContent(readBackJournal);
  }
}

async function abortDesktopMigration(
  ctx: DesktopMigrationContext,
  record: StorageMigrationRecord,
  err: unknown,
): Promise<never> {
  await cleanupAuxFiles(ctx.input.fs, ctx.input.targetDir, ctx.trackedFiles, [
    V4_STAGING_SUFFIX,
    V3_BACKUP_SUFFIX,
  ]);
  const message = err instanceof Error ? err.message : String(err);
  const aborted = withRecordPatch(record, {
    phase: "aborted",
    updatedAt: ctx.nowIso(),
    committedAt: null,
    completedAt: null,
    lastError: message,
  });
  await writeRecord(ctx.input.fs, ctx.recordPath, aborted);
  if (isQuotaLikeError(err)) {
    throw new DesktopStorageMigrationError("QUOTA_EXCEEDED", message, err);
  }
  if (err instanceof DesktopStorageMigrationError) throw err;
  throw new DesktopStorageMigrationError("MIGRATION_STEP_FAILED", message, err);
}

async function executeDesktopStorageMigrationLocked(
  ctx: DesktopMigrationContext,
): Promise<DesktopStorageMigrationResult> {
  const { input, nowIso, toStorageVersion, toProtocolVersion, trackedFiles, recordPath } = ctx;
  const existingRaw = await input.fs.readFile(recordPath);
  const existingParsed = parseStorageMigrationRecord(existingRaw);
  if (existingParsed && !existingParsed.ok) {
    throw new DesktopStorageMigrationError(
      "CORRUPT_MIGRATION_RECORD",
      `Corrupt desktop migration record: ${existingParsed.detail}`,
    );
  }

  const currentGeneration = await readWriterGeneration(input.fs, input.targetDir);
  if (existingParsed?.ok && isStorageMigrationTerminalComplete(existingParsed.value)) {
    const liveCp = await verifyDesktopFilesStrictly({
      fs: input.fs,
      targetDir: input.targetDir,
      toStorageVersion: existingParsed.value.toStorageVersion,
      toProtocolVersion,
    });
    return {
      status: "already_completed",
      record: existingParsed.value,
      checkpoint: liveCp,
      writerGeneration: currentGeneration,
    };
  }
  if (existingParsed?.ok && shouldResumeStorageMigrationForward(existingParsed.value)) {
    return resumeDesktopStorageMigration(ctx, existingParsed.value, currentGeneration);
  }
  if (
    input.expectedWriterGeneration !== undefined &&
    currentGeneration !== input.expectedWriterGeneration
  ) {
    throw new DesktopStorageMigrationError(
      "STALE_WRITER",
      `Expected desktop writer generation ${input.expectedWriterGeneration}, got ${currentGeneration}`,
    );
  }

  // Stage 1: Single-writer isolation (mirror stopped, generation incremented).
  const nextGeneration = currentGeneration + 1;
  await writeWriterGeneration(input.fs, input.targetDir, nextGeneration, nowIso());
  let record = createInitialDesktopMigrationRecord(ctx, nowIso());
  await writeRecord(input.fs, recordPath, record);
  await input.onStage?.("after_prepare");

  let staged: DesktopStagedFiles;
  try {
    // Stage 2: Copy v3 backups and write v4 staging files while leaving live v3 untouched.
    record = withRecordPatch(record, { phase: "copying", updatedAt: nowIso() });
    await writeRecord(input.fs, recordPath, record);
    staged = await copyDesktopFilesToStaging(ctx);
    await input.onStage?.("after_copy");

    // Stage 3: SHA-256 and count/identity reconciliation.
    record = withRecordPatch(record, { phase: "reconciling", updatedAt: nowIso() });
    await writeRecord(input.fs, recordPath, record);
    await reconcileDesktopStagedFiles(input.fs, staged);
    await input.onStage?.("after_reconcile");
  } catch (err) {
    return abortDesktopMigration(ctx, record, err);
  }

  // Stage 4: Record committed state BEFORE atomic switch.
  const committedAt = nowIso();
  const upgradedCheckpoint = staged.upgradedCheckpoint;
  record = withRecordPatch(record, {
    phase: "committed",
    updatedAt: committedAt,
    committedAt,
    completedAt: null,
    checksums: staged.checksums,
    counts: {
      outbox: upgradedCheckpoint?.completedMutationIds.length ?? 0,
      deadLetters: 0,
      pendingBlobs: upgradedCheckpoint?.completedAttachmentIds.length ?? 0,
      aliases: upgradedCheckpoint?.idMapEntries.length ?? 0,
      drafts: 0,
    },
    clientIdHash: upgradedCheckpoint ? sha256Hex(upgradedCheckpoint.clientId) : null,
    lastError: null,
  });
  await writeRecord(input.fs, recordPath, record);
  await input.onStage?.("after_commit_record");

  await commitStagingToLive({
    fs: input.fs,
    targetDir: input.targetDir,
    files: trackedFiles,
    checkpointStore: input.checkpointStore,
    checkpointKey: input.checkpointKey,
  });
  await input.onStage?.("after_pointer_switch");

  // Stage 5: Strict v4 readability verification.
  const verifiedCp = await verifyDesktopFilesStrictly({
    fs: input.fs,
    targetDir: input.targetDir,
    toStorageVersion,
    toProtocolVersion,
  });
  record = withRecordPatch(record, {
    phase: "verified",
    updatedAt: nowIso(),
    completedAt: null,
    lastError: null,
  });
  await writeRecord(input.fs, recordPath, record);
  await input.onStage?.("after_verify");

  // Stage 6: Clean up v3 backups & staging only after Stage 5 succeeded.
  await cleanupAuxFiles(input.fs, input.targetDir, trackedFiles, [
    V3_BACKUP_SUFFIX,
    V4_STAGING_SUFFIX,
  ]);
  await input.onStage?.("after_cleanup");

  const completedAt = nowIso();
  record = withRecordPatch(record, {
    phase: "completed",
    updatedAt: completedAt,
    completedAt,
    lastError: null,
  });
  await writeRecord(input.fs, recordPath, record);

  return {
    status: "migrated",
    record,
    checkpoint: verifiedCp,
    writerGeneration: nextGeneration,
  };
}

/**
 * Six-stage one-way v3->v4 Desktop storage migrator for Mirror manifest, journal, and
 * migration checkpoint. Pauses `ScheduledMarkdownMirrorController` during isolation and
 * always preserves `clientId`, `nextClientSeq`, `completedMutationIds`, and `writtenRanges`.
 */
export async function runDesktopStorageMigration(
  input: RunDesktopStorageMigrationInput,
): Promise<DesktopStorageMigrationResult> {
  const withLock = input.withLock ?? ((fn: () => Promise<DesktopStorageMigrationResult>) => runWithDirMutex(input.targetDir, fn));
  const nowIso = input.nowIso ?? (() => new Date().toISOString());
  const fromStorageVersion = input.fromStorageVersion ?? LEGACY_LOCAL_SYNC_STORAGE_VERSION;
  const toStorageVersion =
    input.toStorageVersion ??
    LOCAL_SYNC_STORAGE_VERSION + (fromStorageVersion >= LOCAL_SYNC_STORAGE_VERSION ? 1 : 0);
  const toProtocolVersion = input.toProtocolVersion ?? DEFAULT_TARGET_PROTOCOL_VERSION;
  const ctx: DesktopMigrationContext = {
    input,
    nowIso,
    fromStorageVersion,
    toStorageVersion,
    toProtocolVersion,
    trackedFiles: [
      DESKTOP_CHECKPOINT_FILENAME,
      MIRROR_MANIFEST_FILENAME,
      MIRROR_JOURNAL_FILENAME,
    ] as const,
    recordPath: joinMirrorPath(input.targetDir, DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME),
  };

  return withLock(async () => {
    const wasScheduled = input.mirrorController?.isScheduled() === true;
    if (wasScheduled && input.mirrorController) {
      input.mirrorController.stop();
    }
    if (input.mirrorController?.waitForIdle) {
      await input.mirrorController.waitForIdle();
    }
    try {
      return await executeDesktopStorageMigrationLocked(ctx);
    } finally {
      if (wasScheduled && input.mirrorController) {
        input.mirrorController.start();
      }
    }
  });
}
