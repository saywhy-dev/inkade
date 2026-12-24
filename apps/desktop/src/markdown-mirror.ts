import {
  DOCUMENT_KINDS,
  renderOutlineNodesToMarkdown,
  serializeMarkdownWithFrontmatter,
  sha256Hex,
  type DocumentKind,
  type OutlineNode,
} from "@inkade/core";
import {
  ignoreExpectedError,
  isNonNegSafeIntPure,
  isPlainRecordPure,
  isStorageMigrationTerminalComplete,
  parseStorageMigrationRecord,
} from "@inkade/core/worker-safe";

export interface MirrorFileSystem {
  mkdir(dirPath: string, options?: { readonly recursive?: boolean }): Promise<void>;
  readFile(filePath: string): Promise<string | null>;
  writeFile(filePath: string, content: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
  rename?(fromPath: string, toPath: string): Promise<void>;
}

export interface MarkdownMirrorSpace {
  readonly id: string;
  readonly slug?: string | null | undefined;
  readonly name?: string | null | undefined;
}

export interface MarkdownMirrorDocument {
  readonly id: string;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly spaceId: string;
  readonly status?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly contentMarkdown?: string | null | undefined;
  readonly contentText?: string | null | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly updatedAt: string;
  readonly version: number;
}

export const MIRROR_MANIFEST_FILENAME = "_inkade-mirror-manifest.json";
export const MIRROR_JOURNAL_FILENAME = "_inkade-mirror-journal.json";
export const MIRROR_MANIFEST_VERSION = 2;
export const DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME = "_inkade-storage-migration-v3-v4.json";
export const DESKTOP_WRITER_GENERATION_FILENAME = "_inkade-storage-writer-generation.json";

/**
 * Written before any document file and removed after the manifest is committed. Its presence
 * means a previous run aborted, so files matching its hashes are Inkade's own partial writes
 * and may be repaired on recovery instead of being mistaken for user-owned files.
 */
interface MirrorJournal {
  readonly version: 1;
  readonly mirroredAt: string;
  readonly files: Readonly<Record<string, { readonly path: string; readonly sha256: string }>>;
}

export type MirrorConflictReason = "external-modification" | "unmanaged-path";

/** A file we deliberately left on disk because changing it would destroy user-owned data. */
export interface MarkdownMirrorConflict {
  readonly documentId: string;
  readonly relativePath: string;
  readonly reason: MirrorConflictReason;
}

/**
 * The manifest describes exactly what Inkade wrote and verified in a real directory.
 * An entry is never advanced until its file was written and read back successfully.
 */
export interface MarkdownMirrorManifest {
  readonly version: typeof MIRROR_MANIFEST_VERSION;
  readonly mirroredAt: string;
  readonly documentCount: number;
  readonly sha256ByDocId: Readonly<Record<string, string>>;
  readonly relativePathByDocId: Readonly<Record<string, string>>;
  readonly conflicts: readonly MarkdownMirrorConflict[];
}

export interface RunMarkdownEscapeMirrorInput {
  readonly pullAllDocuments: () => Promise<readonly MarkdownMirrorDocument[]>;
  readonly spaces: readonly MarkdownMirrorSpace[];
  readonly fs: MirrorFileSystem;
  readonly targetDir: string;
  readonly expectedWriterGeneration?: number | undefined;
  readonly nowIso?: () => string;
}

export interface MarkdownMirrorRunResult {
  readonly mirroredAt: string;
  readonly targetDir: string;
  readonly documentCount: number;
  readonly writtenFiles: readonly string[];
  readonly skippedFiles: readonly string[];
  readonly removedFiles: readonly string[];
  /** Files Inkade deliberately left untouched because they were modified outside the app. */
  readonly conflicts: readonly MarkdownMirrorConflict[];
  readonly manifest: MarkdownMirrorManifest;
}

export interface RenderedMirrorFile {
  readonly documentId: string;
  readonly relativePath: string;
  readonly content: string;
  readonly sha256: string;
}

export interface ScheduledMarkdownMirrorOptions<T = MarkdownMirrorRunResult> {
  readonly intervalMs: number;
  readonly runMirror: () => Promise<T>;
  readonly onError?: (error: unknown) => void;
}

export interface ScheduledMarkdownMirrorController<T = MarkdownMirrorRunResult> {
  start(): void;
  stop(): void;
  runNow(): Promise<T>;
  waitForIdle?(): Promise<void>;
  isRunning(): boolean;
  isScheduled(): boolean;
  getLastError(): unknown;
}

const MAX_SEGMENT_LENGTH = 80;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

interface NodeFsPromisesLike {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string, encoding: "utf8"): Promise<void>;
  unlink(path: string): Promise<void>;
}

/** The operations that can abort a mirror run before the manifest is advanced. */
export type MirrorFsOperation = "mkdir" | "read" | "write" | "verify" | "unlink" | "manifest";

/**
 * Thrown for any failed filesystem operation or read-back hash mismatch. The manifest is only
 * written after every operation succeeds, so a thrown error always means it was not advanced.
 */
export class MarkdownMirrorOperationError extends Error {
  readonly operation: MirrorFsOperation;
  readonly path: string;
  readonly code: string | null;

  constructor(operation: MirrorFsOperation, path: string, code: string | null, detail: string) {
    super(`${operation} failed for ${path}${code ? ` (${code})` : ""}: ${detail}`);
    this.name = "MarkdownMirrorOperationError";
    this.operation = operation;
    this.path = path;
    this.code = code;
  }
}

function isErrnoNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "ENOENT";
}

function readErrnoCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function describeFsError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/[\\/]+$/, "") || "/";
}

function isSafeMirrorRelativePath(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed !== raw) return false;
  if (/[\0\\]/.test(trimmed)) return false;
  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) return false;
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
    return false;
  }
  if (trimmed === MIRROR_MANIFEST_FILENAME) return false;
  return true;
}

/**
 * Resolves a manifest-relative path strictly inside `targetDir`, returning `null` if it
 * contains traversal segments, absolute prefixes, backslashes, NUL bytes, or escapes `targetDir`.
 */
function resolveContainedMirrorPath(targetDir: string, relativePath: string): string | null {
  const cleanRoot = trimTrailingSlashes(targetDir.replace(/\\/g, "/"));
  if (!cleanRoot || !isSafeMirrorRelativePath(relativePath)) {
    return null;
  }
  const joined = joinMirrorPath(cleanRoot, relativePath);
  const rootPrefix = cleanRoot === "/" ? "/" : `${cleanRoot}/`;
  if (!joined.startsWith(rootPrefix) || joined === cleanRoot) {
    return null;
  }
  return joined;
}

export function joinMirrorPath(...segments: readonly string[]): string {
  const cleaned: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const raw = segments[index] ?? "";
    if (!raw) continue;
    if (index === 0) {
      cleaned.push(trimTrailingSlashes(raw));
    } else {
      cleaned.push(raw.replace(/^[\\/]+|[\\/]+$/g, ""));
    }
  }
  return cleaned.filter(Boolean).join("/");
}

function dirnameMirrorPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) {
    return lastSlash === 0 ? "/" : ".";
  }
  return normalized.slice(0, lastSlash);
}

function sanitizeMirrorSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize("NFKC")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\.\.+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!cleaned) return fallback;
  return Array.from(cleaned).slice(0, MAX_SEGMENT_LENGTH).join("").replace(/[-.]+$/g, "") || fallback;
}

function deriveShortDocId(docId: string): string {
  const withoutPrefix = docId.replace(/^doc_/, "");
  const safe = withoutPrefix.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safe) return "doc";
  return safe.length > 8 ? safe.slice(-8) : safe;
}

function resolveDocumentBodyMarkdown(doc: MarkdownMirrorDocument): string {
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline && doc.outlineNodes !== undefined) {
    return renderOutlineNodesToMarkdown(doc.outlineNodes);
  }
  return doc.contentMarkdown ?? doc.contentText ?? "";
}

function isActiveMirrorDocument(doc: MarkdownMirrorDocument): boolean {
  if (doc.deletedAt !== undefined && doc.deletedAt !== null) return false;
  return doc.status !== "trashed" && doc.status !== "deleted";
}

/**
 * Single source of truth for mirror file paths, rendering, and hashes. Both the real desktop
 * directory writer and the Web snapshot exporter use this function, so an exported manifest
 * can never list a document that is absent from the archive.
 */
export function renderMirrorDocuments(input: {
  readonly documents: readonly MarkdownMirrorDocument[];
  readonly spaces: readonly MarkdownMirrorSpace[];
}): readonly RenderedMirrorFile[] {
  const spacesById = new Map<string, MarkdownMirrorSpace>();
  for (const space of input.spaces) spacesById.set(space.id, space);

  return input.documents
    .filter(isActiveMirrorDocument)
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((doc) => {
      const space = spacesById.get(doc.spaceId);
      const rawSpaceLabel = space?.slug ?? space?.name ?? doc.spaceId;
      const spaceSlug = sanitizeMirrorSegment(rawSpaceLabel.toLowerCase(), "general");
      const safeTitle = sanitizeMirrorSegment(doc.title, "untitled");
      const shortId = deriveShortDocId(doc.id);
      const relativePath = joinMirrorPath(spaceSlug, `${safeTitle}-${shortId}.md`);
      const content = serializeMarkdownWithFrontmatter({
        bodyMarkdown: resolveDocumentBodyMarkdown(doc),
        frontmatter: {
          id: doc.id,
          title: doc.title,
          kind: doc.kind,
          space: spaceSlug,
          tags: [...(doc.tags ?? [])],
          updatedAt: doc.updatedAt,
          version: doc.version,
        },
        keyOrder: ["id", "title", "kind", "space", "tags", "updatedAt", "version"],
      });
      return {
        documentId: doc.id,
        relativePath,
        content,
        sha256: sha256Hex(content),
      };
    });
}

function parseMirrorJournal(raw: string | null): MirrorJournal | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecordPure(parsed)) return null;
    if (parsed["version"] !== 1 || !isPlainRecordPure(parsed["files"])) {
      return null;
    }
    const mirroredAt = parsed["mirroredAt"];
    if (typeof mirroredAt !== "string" || mirroredAt.trim().length === 0) {
      return null;
    }
    const files: Record<string, { path: string; sha256: string }> = {};
    for (const [docId, value] of Object.entries(parsed["files"])) {
      if (!isPlainRecordPure(value)) continue;
      if (
        typeof value["path"] === "string" &&
        isSafeMirrorRelativePath(value["path"]) &&
        typeof value["sha256"] === "string" &&
        SHA256_HEX_RE.test(value["sha256"])
      ) {
        files[docId] = { path: value["path"], sha256: value["sha256"] };
      }
    }
    return {
      version: 1,
      mirroredAt,
      files,
    };
  } catch (err) {
    // A corrupt journal must never authorize overwriting any file.
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

function parsePreviousManifest(raw: string | null): MarkdownMirrorManifest | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid mirror manifest JSON at ${MIRROR_MANIFEST_FILENAME}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!isPlainRecordPure(parsed)) return null;
  const rawShaObj = isPlainRecordPure(parsed["sha256ByDocId"]) ? parsed["sha256ByDocId"] : {};
  const shaObj: Record<string, string> = {};
  for (const [docId, sha] of Object.entries(rawShaObj)) {
    if (typeof sha === "string" && SHA256_HEX_RE.test(sha)) {
      shaObj[docId] = sha;
    }
  }
  const rawPathObj = isPlainRecordPure(parsed["relativePathByDocId"])
    ? parsed["relativePathByDocId"]
    : {};
  const pathObj: Record<string, string> = {};
  for (const [docId, relPath] of Object.entries(rawPathObj)) {
    if (typeof relPath === "string" && isSafeMirrorRelativePath(relPath)) {
      pathObj[docId] = relPath;
    }
  }
  const conflicts: MarkdownMirrorConflict[] = Array.isArray(parsed["conflicts"])
    ? (parsed["conflicts"] as unknown[]).flatMap((entry): MarkdownMirrorConflict[] => {
        if (!isPlainRecordPure(entry)) return [];
        if (typeof entry["documentId"] !== "string" || typeof entry["relativePath"] !== "string") return [];
        if (entry["reason"] !== "external-modification" && entry["reason"] !== "unmanaged-path") return [];
        return [{
          documentId: entry["documentId"],
          relativePath: entry["relativePath"],
          reason: entry["reason"],
        }];
      })
    : [];
  const rawDocCount = parsed["documentCount"];
  return {
    version: MIRROR_MANIFEST_VERSION,
    mirroredAt: typeof parsed["mirroredAt"] === "string" ? parsed["mirroredAt"] : "",
    documentCount: isNonNegSafeIntPure(rawDocCount) ? rawDocCount : 0,
    sha256ByDocId: shaObj,
    relativePathByDocId: pathObj,
    conflicts,
  };
}

async function readOptionalFile(fs: MirrorFileSystem, filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if (isErrnoNotFound(error)) return null;
    throw new MarkdownMirrorOperationError("read", filePath, readErrnoCode(error), describeFsError(error));
  }
}

async function unlinkOptionalFile(fs: MirrorFileSystem, filePath: string): Promise<boolean> {
  try {
    await fs.unlink(filePath);
    return true;
  } catch (error) {
    if (isErrnoNotFound(error)) return false;
    throw new MarkdownMirrorOperationError("unlink", filePath, readErrnoCode(error), describeFsError(error));
  }
}

async function ensureParentDirectory(
  fs: MirrorFileSystem,
  parentDir: string,
  createdDirs: Set<string>,
): Promise<void> {
  if (createdDirs.has(parentDir)) return;
  try {
    await fs.mkdir(parentDir, { recursive: true });
  } catch (error) {
    throw new MarkdownMirrorOperationError("mkdir", parentDir, readErrnoCode(error), describeFsError(error));
  }
  createdDirs.add(parentDir);
}

/** Writes and immediately reads the file back; a mismatched hash aborts the whole run. */
async function writeVerifiedFile(
  fs: MirrorFileSystem,
  absolutePath: string,
  relativePath: string,
  content: string,
  operation: MirrorFsOperation,
): Promise<void> {
  const expectedSha256 = sha256Hex(content);
  try {
    await fs.writeFile(absolutePath, content);
  } catch (error) {
    throw new MarkdownMirrorOperationError(
      operation,
      absolutePath,
      readErrnoCode(error),
      describeFsError(error),
    );
  }
  const readBack = await readOptionalFile(fs, absolutePath);
  const actualSha256 = readBack === null ? null : sha256Hex(readBack);
  if (actualSha256 !== expectedSha256) {
    throw new MarkdownMirrorOperationError(
      "verify",
      absolutePath,
      null,
      `read-back hash mismatch for ${relativePath}: expected ${expectedSha256}, got ${actualSha256 ?? "missing file"}`,
    );
  }
}

async function readDiskSha256(fs: MirrorFileSystem, absolutePath: string): Promise<string | null> {
  const content = await readOptionalFile(fs, absolutePath);
  return content === null ? null : sha256Hex(content);
}

/**
 * Lazily binds `node:fs/promises` only when invoked in Node/Bun runtimes so browser bundles stay clean.
 */
export function createNodeMirrorFileSystem(): MirrorFileSystem {
  const loadFs = async (): Promise<NodeFsPromisesLike> => {
    const specifier = ["node", "fs/promises"].join(":");
    return (await import(/* @vite-ignore */ specifier)) as NodeFsPromisesLike;
  };

  return {
    async mkdir(dirPath, options) {
      const fsPromises = await loadFs();
      await fsPromises.mkdir(dirPath, { recursive: options?.recursive ?? true });
    },
    async readFile(filePath) {
      const fsPromises = await loadFs();
      try {
        return await fsPromises.readFile(filePath, "utf8");
      } catch (error) {
        if (isErrnoNotFound(error)) return null;
        throw error;
      }
    },
    async writeFile(filePath, content) {
      const fsPromises = await loadFs();
      await fsPromises.writeFile(filePath, content, "utf8");
    },
    async unlink(filePath) {
      const fsPromises = await loadFs();
      try {
        await fsPromises.unlink(filePath);
      } catch (error) {
        if (isErrnoNotFound(error)) return;
        throw error;
      }
    },
  };
}

interface PlannedMirrorWrite {
  readonly file: RenderedMirrorFile;
  readonly absolutePath: string;
}

interface MirrorPlan {
  readonly writes: readonly PlannedMirrorWrite[];
  readonly skippedFiles: readonly string[];
  readonly conflicts: readonly MarkdownMirrorConflict[];
  readonly pendingRenames: readonly {
    readonly documentId: string;
    readonly relativePath: string;
    readonly expectedSha256: string;
  }[];
  readonly sha256ByDocId: Record<string, string>;
  readonly relativePathByDocId: Record<string, string>;
}

/**
 * Decides every file action before touching the directory, so the recovery journal lists
 * exactly the files this run is about to write.
 */
async function planMirrorRun(input: {
  readonly fs: MirrorFileSystem;
  readonly targetDir: string;
  readonly renderedFiles: readonly RenderedMirrorFile[];
  readonly prevShaByDocId: Readonly<Record<string, string>>;
  readonly prevPathByDocId: Readonly<Record<string, string>>;
  readonly priorJournal: MirrorJournal | null;
}): Promise<MirrorPlan> {
  const writes: PlannedMirrorWrite[] = [];
  const skippedFiles: string[] = [];
  const conflicts: MarkdownMirrorConflict[] = [];
  const pendingRenames: Array<{
    documentId: string;
    relativePath: string;
    expectedSha256: string;
  }> = [];
  const sha256ByDocId: Record<string, string> = {};
  const relativePathByDocId: Record<string, string> = {};

  for (const file of input.renderedFiles) {
    const absolutePath = resolveContainedMirrorPath(input.targetDir, file.relativePath);
    if (!absolutePath) {
      throw new Error(`Refusing to write mirror document outside targetDir: ${file.relativePath}`);
    }
    const prevSha = input.prevShaByDocId[file.documentId];
    const prevRelPath = input.prevPathByDocId[file.documentId];
    const isManaged = typeof prevSha === "string" && typeof prevRelPath === "string";
    const priorEntry = input.priorJournal?.files[file.documentId];
    const isInFlightInkadeWrite =
      priorEntry?.path === file.relativePath && priorEntry?.sha256 === file.sha256;
    const diskSha256 = await readDiskSha256(input.fs, absolutePath);
    const priorJournalMatchesDisk =
      priorEntry !== undefined &&
      priorEntry.path === file.relativePath &&
      diskSha256 !== null &&
      diskSha256 === priorEntry.sha256;
    const recordManaged = (sha256: string, relativePath: string): void => {
      sha256ByDocId[file.documentId] = sha256;
      relativePathByDocId[file.documentId] = relativePath;
    };

    if (isManaged && prevRelPath === file.relativePath) {
      if (diskSha256 === file.sha256 || (diskSha256 === prevSha && file.sha256 === prevSha)) {
        skippedFiles.push(file.relativePath);
        recordManaged(file.sha256, file.relativePath);
        continue;
      }
      if (diskSha256 !== null && diskSha256 !== prevSha && !priorJournalMatchesDisk) {
        // Inkade's last write was changed outside the app: preserve the user's edit.
        conflicts.push({
          documentId: file.documentId,
          relativePath: file.relativePath,
          reason: "external-modification",
        });
        recordManaged(prevSha, prevRelPath);
        continue;
      }
      writes.push({ file, absolutePath });
      recordManaged(file.sha256, file.relativePath);
      continue;
    }

    if (
      diskSha256 !== null &&
      diskSha256 !== file.sha256 &&
      !isInFlightInkadeWrite &&
      !priorJournalMatchesDisk
    ) {
      // A file already occupies this path and Inkade never wrote it: never overwrite it.
      conflicts.push({
        documentId: file.documentId,
        relativePath: file.relativePath,
        reason: "unmanaged-path",
      });
      if (isManaged) recordManaged(prevSha, prevRelPath);
      continue;
    }

    if (
      diskSha256 === null ||
      ((isInFlightInkadeWrite || priorJournalMatchesDisk) && diskSha256 !== file.sha256)
    ) {
      writes.push({ file, absolutePath });
    } else {
      // The desired bytes are already on disk (e.g. a run aborted before the manifest advanced).
      skippedFiles.push(file.relativePath);
    }
    recordManaged(file.sha256, file.relativePath);

    // A rename/move only releases its old managed path after the new file was verified.
    if (isManaged && prevRelPath !== file.relativePath) {
      pendingRenames.push({
        documentId: file.documentId,
        relativePath: prevRelPath,
        expectedSha256: prevSha,
      });
    }
  }

  return {
    writes,
    skippedFiles,
    conflicts,
    pendingRenames,
    sha256ByDocId,
    relativePathByDocId,
  };
}

async function applyMirrorWrites(
  fs: MirrorFileSystem,
  writes: readonly PlannedMirrorWrite[],
  createdDirs: Set<string>,
): Promise<string[]> {
  const writtenFiles: string[] = [];
  for (const write of writes) {
    await ensureParentDirectory(fs, dirnameMirrorPath(write.absolutePath), createdDirs);
    await writeVerifiedFile(fs, write.absolutePath, write.file.relativePath, write.file.content, "write");
    writtenFiles.push(write.file.relativePath);
  }
  return writtenFiles;
}

/**
 * Removes only files Inkade itself wrote and that still hold the exact mirrored bytes.
 * Externally modified copies are reported as conflicts and left untouched.
 */
async function pruneMirrorPaths(input: {
  readonly fs: MirrorFileSystem;
  readonly targetDir: string;
  readonly pendingRenames: MirrorPlan["pendingRenames"];
  readonly inactiveEntries: readonly { readonly documentId: string; readonly relativePath: string; readonly expectedSha256: string }[];
}): Promise<{ readonly removedFiles: string[]; readonly conflicts: MarkdownMirrorConflict[] }> {
  const removedFiles: string[] = [];
  const conflicts: MarkdownMirrorConflict[] = [];
  const candidates = [
    ...input.pendingRenames,
    ...input.inactiveEntries.map((entry) => ({
      documentId: entry.documentId,
      relativePath: entry.relativePath,
      expectedSha256: entry.expectedSha256,
    })),
  ];
  for (const candidate of candidates) {
    const absolutePath = resolveContainedMirrorPath(input.targetDir, candidate.relativePath);
    if (!absolutePath) continue;
    const diskSha256 = await readDiskSha256(input.fs, absolutePath);
    if (diskSha256 === null) continue;
    if (diskSha256 !== candidate.expectedSha256) {
      conflicts.push({
        documentId: candidate.documentId,
        relativePath: candidate.relativePath,
        reason: "external-modification",
      });
      continue;
    }
    if (await unlinkOptionalFile(input.fs, absolutePath)) {
      removedFiles.push(candidate.relativePath);
    }
  }
  return { removedFiles, conflicts };
}

/**
 * Mirrors active documents into a real directory with fail-closed semantics:
 * every write is read back, only manifest-managed files whose hash still matches are removed,
 * and the manifest is advanced only after the whole run succeeded.
 */
async function assertMirrorStorageFence(
  fs: MirrorFileSystem,
  targetDir: string,
  expectedWriterGeneration: number | undefined,
): Promise<void> {
  const recordRaw = await readOptionalFile(
    fs,
    joinMirrorPath(targetDir, DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME),
  );
  const parsed = parseStorageMigrationRecord(recordRaw);
  if (parsed && !parsed.ok) {
    throw new Error(
      `Desktop mirror blocked: corrupt storage migration record (${parsed.detail})`,
    );
  }
  if (
    parsed?.ok &&
    parsed.value.phase !== "aborted" &&
    !isStorageMigrationTerminalComplete(parsed.value)
  ) {
    throw new Error(
      `Desktop mirror blocked: storage migration in progress (phase=${parsed.value.phase})`,
    );
  }
  if (expectedWriterGeneration === undefined) return;
  const genRaw = await readOptionalFile(
    fs,
    joinMirrorPath(targetDir, DESKTOP_WRITER_GENERATION_FILENAME),
  );
  let currentGeneration = 0;
  if (genRaw) {
    try {
      const genDoc: unknown = JSON.parse(genRaw);
      if (isPlainRecordPure(genDoc) && isNonNegSafeIntPure(genDoc.generation)) {
        currentGeneration = genDoc.generation;
      }
    } catch {
      throw new Error("Desktop mirror blocked: corrupt writer generation file");
    }
  }
  if (currentGeneration !== expectedWriterGeneration) {
    throw new Error(
      `Desktop mirror stale writer blocked: expected generation ${expectedWriterGeneration}, current ${currentGeneration}`,
    );
  }
}

export async function runMarkdownEscapeMirror(
  input: RunMarkdownEscapeMirrorInput,
): Promise<MarkdownMirrorRunResult> {
  const targetDir = trimTrailingSlashes(input.targetDir);
  if (!targetDir) {
    throw new Error("Markdown mirror targetDir must be non-empty.");
  }

  await assertMirrorStorageFence(input.fs, targetDir, input.expectedWriterGeneration);

  const mirroredAt = (input.nowIso ?? (() => new Date().toISOString()))();
  const manifestPath = joinMirrorPath(targetDir, MIRROR_MANIFEST_FILENAME);
  try {
    await input.fs.mkdir(targetDir, { recursive: true });
  } catch (error) {
    throw new MarkdownMirrorOperationError("mkdir", targetDir, readErrnoCode(error), describeFsError(error));
  }

  const previousManifest = parsePreviousManifest(await readOptionalFile(input.fs, manifestPath));
  const prevShaByDocId = previousManifest?.sha256ByDocId ?? {};
  const prevPathByDocId = previousManifest?.relativePathByDocId ?? {};
  const renderedFiles = renderMirrorDocuments({
    documents: await input.pullAllDocuments(),
    spaces: input.spaces,
  });

  const journalPath = joinMirrorPath(targetDir, MIRROR_JOURNAL_FILENAME);
  const priorJournal = parseMirrorJournal(await readOptionalFile(input.fs, journalPath));
  const plan = await planMirrorRun({
    fs: input.fs,
    targetDir,
    renderedFiles,
    prevShaByDocId,
    prevPathByDocId,
    priorJournal,
  });

  const journal: MirrorJournal = {
    version: 1,
    mirroredAt,
    files: Object.fromEntries(
      plan.writes.map((write) => [
        write.file.documentId,
        { path: write.file.relativePath, sha256: write.file.sha256 },
      ]),
    ),
  };
  await writeVerifiedFile(
    input.fs,
    journalPath,
    MIRROR_JOURNAL_FILENAME,
    `${JSON.stringify(journal)}\n`,
    "write",
  );

  const createdDirs = new Set<string>([targetDir]);
  const writtenFiles = await applyMirrorWrites(input.fs, plan.writes, createdDirs);

  const activeDocumentIds = new Set(renderedFiles.map((file) => file.documentId));
  const inactiveEntries = Object.entries(prevPathByDocId)
    .filter(([documentId]) => !activeDocumentIds.has(documentId))
    .map(([documentId, relativePath]) => ({
      documentId,
      relativePath,
      expectedSha256: prevShaByDocId[documentId] ?? "",
    }));
  const pruned = await pruneMirrorPaths({
    fs: input.fs,
    targetDir,
    pendingRenames: plan.pendingRenames,
    inactiveEntries,
  });

  const conflicts = [...plan.conflicts, ...pruned.conflicts];
  const manifest: MarkdownMirrorManifest = {
    version: MIRROR_MANIFEST_VERSION,
    mirroredAt,
    documentCount: renderedFiles.length,
    sha256ByDocId: plan.sha256ByDocId,
    relativePathByDocId: plan.relativePathByDocId,
    conflicts,
  };
  await writeVerifiedFile(
    input.fs,
    manifestPath,
    MIRROR_MANIFEST_FILENAME,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "manifest",
  );

  // Only remove the recovery journal after the manifest is durably committed.
  await unlinkOptionalFile(input.fs, journalPath);

  return {
    mirroredAt,
    targetDir,
    documentCount: renderedFiles.length,
    writtenFiles,
    skippedFiles: plan.skippedFiles,
    removedFiles: pruned.removedFiles,
    conflicts,
    manifest,
  };
}

/**
 * Creates a non-overlapping single-flight scheduler around a Markdown escape mirror runner.
 */
export function createScheduledMarkdownMirror<T = MarkdownMirrorRunResult>(
  options: ScheduledMarkdownMirrorOptions<T>,
): ScheduledMarkdownMirrorController<T> {
  if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) {
    throw new Error(`Invalid markdown mirror intervalMs "${options.intervalMs}": expected positive finite number.`);
  }

  let timerHandle: ReturnType<typeof setInterval> | null = null;
  let inFlightPromise: Promise<T> | null = null;
  let lastError: unknown = null;

  const runNow = (): Promise<T> => {
    if (inFlightPromise) return inFlightPromise;
    const execution = options
      .runMirror()
      .then((result) => {
        lastError = null;
        return result;
      })
      .finally(() => {
        inFlightPromise = null;
      });
    inFlightPromise = execution;
    return execution;
  };

  return {
    start() {
      if (timerHandle !== null) return;
      timerHandle = setInterval(() => {
        if (inFlightPromise !== null) return;
        runNow().catch((error: unknown) => {
          lastError = error;
          try {
            options.onError?.(error);
          } catch (callbackError) {
            ignoreExpectedError(callbackError, "optimistic_secondary");
          }
        });
      }, options.intervalMs);
    },
    stop() {
      if (timerHandle === null) return;
      clearInterval(timerHandle);
      timerHandle = null;
    },
    runNow,
    waitForIdle: async () => {
      if (inFlightPromise !== null) {
        await inFlightPromise.catch(() => undefined);
      }
    },
    isRunning() {
      return inFlightPromise !== null;
    },
    isScheduled() {
      return timerHandle !== null;
    },
    getLastError() {
      return lastError;
    },
  };
}
