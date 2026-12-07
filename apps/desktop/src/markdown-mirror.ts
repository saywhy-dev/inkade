import {
  renderOutlineNodesToMarkdown,
  serializeMarkdownWithFrontmatter,
  sha256Hex,
  type DocumentKind,
  type OutlineNode,
} from "@inkade/core";

export interface MirrorFileSystem {
  mkdir(dirPath: string, options?: { readonly recursive?: boolean }): Promise<void>;
  readFile(filePath: string): Promise<string | null>;
  writeFile(filePath: string, content: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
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

export interface MarkdownMirrorManifest {
  readonly mirroredAt: string;
  readonly documentCount: number;
  readonly sha256ByDocId: Readonly<Record<string, string>>;
  readonly relativePathByDocId: Readonly<Record<string, string>>;
}

export interface RunMarkdownEscapeMirrorInput {
  readonly pullAllDocuments: () => Promise<readonly MarkdownMirrorDocument[]>;
  readonly spaces: readonly MarkdownMirrorSpace[];
  readonly fs: MirrorFileSystem;
  readonly targetDir: string;
  readonly nowIso?: () => string;
}

export interface MarkdownMirrorRunResult {
  readonly mirroredAt: string;
  readonly targetDir: string;
  readonly documentCount: number;
  readonly writtenFiles: readonly string[];
  readonly skippedFiles: readonly string[];
  readonly removedFiles: readonly string[];
  readonly manifest: MarkdownMirrorManifest;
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
  isRunning(): boolean;
  isScheduled(): boolean;
  getLastError(): unknown;
}

const MIRROR_MANIFEST_FILENAME = "_inkade-mirror-manifest.json";
const MAX_SEGMENT_LENGTH = 80;

interface NodeFsPromisesLike {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string, encoding: "utf8"): Promise<void>;
  unlink(path: string): Promise<void>;
}

function isErrnoNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "ENOENT";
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
export function resolveContainedMirrorPath(targetDir: string, relativePath: string): string | null {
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
  return cleaned.slice(0, MAX_SEGMENT_LENGTH).replace(/[-.]+$/g, "") || fallback;
}

function deriveShortDocId(docId: string): string {
  const withoutPrefix = docId.replace(/^doc_/, "");
  const safe = withoutPrefix.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safe) return "doc";
  return safe.length > 8 ? safe.slice(-8) : safe;
}

function resolveDocumentBodyMarkdown(doc: MarkdownMirrorDocument): string {
  if (doc.kind === "outline" && doc.outlineNodes !== undefined) {
    return renderOutlineNodesToMarkdown(doc.outlineNodes);
  }
  return doc.contentMarkdown ?? doc.contentText ?? "";
}

function isActiveMirrorDocument(doc: MarkdownMirrorDocument): boolean {
  if (doc.deletedAt !== undefined && doc.deletedAt !== null) return false;
  return doc.status !== "trashed" && doc.status !== "deleted";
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
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  const shaObj =
    typeof obj["sha256ByDocId"] === "object" && obj["sha256ByDocId"] !== null
      ? (obj["sha256ByDocId"] as Record<string, string>)
      : {};
  const rawPathObj =
    typeof obj["relativePathByDocId"] === "object" && obj["relativePathByDocId"] !== null
      ? (obj["relativePathByDocId"] as Record<string, unknown>)
      : {};
  const pathObj: Record<string, string> = {};
  for (const [docId, relPath] of Object.entries(rawPathObj)) {
    if (typeof relPath === "string" && isSafeMirrorRelativePath(relPath)) {
      pathObj[docId] = relPath;
    }
  }
  return {
    mirroredAt: typeof obj["mirroredAt"] === "string" ? obj["mirroredAt"] : "",
    documentCount: typeof obj["documentCount"] === "number" ? obj["documentCount"] : 0,
    sha256ByDocId: shaObj,
    relativePathByDocId: pathObj,
  };
}

async function readOptionalFile(fs: MirrorFileSystem, filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if (isErrnoNotFound(error)) {
      return null;
    }
    throw error;
  }
}

async function unlinkOptionalFile(fs: MirrorFileSystem, filePath: string): Promise<boolean> {
  try {
    await fs.unlink(filePath);
    return true;
  } catch (error) {
    if (isErrnoNotFound(error)) {
      return false;
    }
    throw error;
  }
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
        if (isErrnoNotFound(error)) {
          return null;
        }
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
        if (isErrnoNotFound(error)) {
          return;
        }
        throw error;
      }
    },
  };
}

/**
 * Exports all active documents into a pure-Markdown directory tree with YAML frontmatter and
 * incremental SHA-256 diffing against `_inkade-mirror-manifest.json`.
 */
export async function runMarkdownEscapeMirror(
  input: RunMarkdownEscapeMirrorInput,
): Promise<MarkdownMirrorRunResult> {
  const targetDir = trimTrailingSlashes(input.targetDir);
  if (!targetDir) {
    throw new Error("Markdown mirror targetDir must be non-empty.");
  }

  const mirroredAt = (input.nowIso ?? (() => new Date().toISOString()))();
  const manifestPath = joinMirrorPath(targetDir, MIRROR_MANIFEST_FILENAME);
  await input.fs.mkdir(targetDir, { recursive: true });

  const previousManifest = parsePreviousManifest(
    await readOptionalFile(input.fs, manifestPath),
  );
  const prevShaByDocId = previousManifest?.sha256ByDocId ?? {};
  const prevPathByDocId = previousManifest?.relativePathByDocId ?? {};

  const spacesById = new Map<string, MarkdownMirrorSpace>();
  for (const space of input.spaces) {
    spacesById.set(space.id, space);
  }

  const allDocs = await input.pullAllDocuments();
  const activeDocs = allDocs
    .filter(isActiveMirrorDocument)
    .sort((left, right) => left.id.localeCompare(right.id));

  const nextShaByDocId: Record<string, string> = {};
  const nextPathByDocId: Record<string, string> = {};
  const writtenFiles: string[] = [];
  const skippedFiles: string[] = [];
  const removedFiles: string[] = [];
  const createdDirs = new Set<string>([targetDir]);

  for (const doc of activeDocs) {
    const space = spacesById.get(doc.spaceId);
    const rawSpaceLabel = space?.slug ?? space?.name ?? doc.spaceId;
    const spaceSlug = sanitizeMirrorSegment(rawSpaceLabel.toLowerCase(), "general");
    const safeTitle = sanitizeMirrorSegment(doc.title, "untitled");
    const shortId = deriveShortDocId(doc.id);
    const relativePath = joinMirrorPath(spaceSlug, `${safeTitle}-${shortId}.md`);
    const absolutePath = resolveContainedMirrorPath(targetDir, relativePath);
    if (!absolutePath) {
      throw new Error(`Refusing to write mirror document outside targetDir: ${relativePath}`);
    }

    const rendered = serializeMarkdownWithFrontmatter({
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
    const contentSha256 = sha256Hex(rendered);

    nextShaByDocId[doc.id] = contentSha256;
    nextPathByDocId[doc.id] = relativePath;

    const prevSha = prevShaByDocId[doc.id];
    const prevRelPath = prevPathByDocId[doc.id];

    if (prevSha === contentSha256 && prevRelPath === relativePath) {
      skippedFiles.push(relativePath);
      continue;
    }

    const parentDir = dirnameMirrorPath(absolutePath);
    if (!createdDirs.has(parentDir)) {
      await input.fs.mkdir(parentDir, { recursive: true });
      createdDirs.add(parentDir);
    }

    await input.fs.writeFile(absolutePath, rendered);
    writtenFiles.push(relativePath);

    if (prevRelPath && prevRelPath !== relativePath) {
      const staleAbsPath = resolveContainedMirrorPath(targetDir, prevRelPath);
      if (staleAbsPath && (await unlinkOptionalFile(input.fs, staleAbsPath))) {
        removedFiles.push(prevRelPath);
      }
    }
  }

  const activeDocIds = new Set(activeDocs.map((doc) => doc.id));
  for (const [oldDocId, oldRelPath] of Object.entries(prevPathByDocId)) {
    if (activeDocIds.has(oldDocId)) continue;
    const staleAbsPath = resolveContainedMirrorPath(targetDir, oldRelPath);
    if (staleAbsPath && (await unlinkOptionalFile(input.fs, staleAbsPath))) {
      removedFiles.push(oldRelPath);
    }
  }

  const manifest: MarkdownMirrorManifest = {
    mirroredAt,
    documentCount: activeDocs.length,
    sha256ByDocId: nextShaByDocId,
    relativePathByDocId: nextPathByDocId,
  };
  await input.fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    mirroredAt,
    targetDir,
    documentCount: activeDocs.length,
    writtenFiles,
    skippedFiles,
    removedFiles,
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
    if (inFlightPromise) {
      return inFlightPromise;
    }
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
          options.onError?.(error);
        });
      }, options.intervalMs);
    },
    stop() {
      if (timerHandle === null) return;
      clearInterval(timerHandle);
      timerHandle = null;
    },
    runNow,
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
