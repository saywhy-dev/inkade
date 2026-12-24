import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "@inkade/core";
import {
  createNodeMirrorFileSystem,
  createScheduledMarkdownMirror,
  MarkdownMirrorOperationError,
  MIRROR_JOURNAL_FILENAME,
  MIRROR_MANIFEST_FILENAME,
  MIRROR_MANIFEST_VERSION,
  renderMirrorDocuments,
  runMarkdownEscapeMirror,
  type MarkdownMirrorDocument,
  type MarkdownMirrorRunResult,
  type MarkdownMirrorSpace,
  type MirrorFileSystem,
} from "./markdown-mirror.ts";

const NOW = "2026-12-07T00:00:00.000Z";
const TEMP_DIRS: string[] = [];

const SPACES: readonly MarkdownMirrorSpace[] = [
  { id: "spc_notes", slug: "notes", name: "Notes" },
  { id: "spc_lab", slug: "lab", name: "Lab" },
];

afterEach(() => {
  while (TEMP_DIRS.length > 0) {
    const dir = TEMP_DIRS.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  return dir;
}

function makeDoc(
  id: string,
  title: string,
  overrides: Partial<MarkdownMirrorDocument> = {},
): MarkdownMirrorDocument {
  return {
    id,
    title,
    kind: "article",
    spaceId: "spc_notes",
    status: "active",
    tags: ["mirror"],
    contentMarkdown: `# ${title}\n\nBody of ${title}\n`,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  };
}

function makeSixDocs(): readonly MarkdownMirrorDocument[] {
  return Array.from({ length: 6 }, (_, index) =>
    makeDoc(`doc_mirror_${index}_aaaaaaaa`, `Doc ${index}`),
  );
}

function expectedPaths(docs: readonly MarkdownMirrorDocument[]): Map<string, string> {
  const rendered = renderMirrorDocuments({ documents: docs, spaces: SPACES });
  return new Map(rendered.map((file) => [file.documentId, file.relativePath]));
}

function readManifestRaw(targetDir: string): Promise<string> {
  return readFile(join(targetDir, MIRROR_MANIFEST_FILENAME), "utf8");
}

function readText(filePath: string): Promise<string> {
  return readFile(filePath, "utf8");
}

interface FaultInjection {
  readonly failWrite?: ((absolutePath: string) => Error | null) | undefined;
  readonly failUnlink?: ((absolutePath: string) => Error | null) | undefined;
  readonly failMkdir?: ((absolutePath: string) => Error | null) | undefined;
  readonly corruptWrite?: ((absolutePath: string, content: string) => string | null) | undefined;
  readonly failManifestWrite?: (() => Error | null) | undefined;
}

function errnoError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

/** Wraps the real node mirror filesystem so failures can be injected deterministically. */
function createFaultyMirrorFs(
  fault: FaultInjection,
): { readonly fs: MirrorFileSystem; readonly writes: string[]; readonly unlinks: string[] } {
  const nodeFs = createNodeMirrorFileSystem();
  const writes: string[] = [];
  const unlinks: string[] = [];
  const fs: MirrorFileSystem = {
    async mkdir(dirPath, options) {
      const failure = fault.failMkdir?.(dirPath) ?? null;
      if (failure) throw failure;
      await nodeFs.mkdir(dirPath, options);
    },
    async readFile(filePath) {
      return await nodeFs.readFile(filePath);
    },
    async writeFile(filePath, content) {
      if (filePath.endsWith(MIRROR_MANIFEST_FILENAME)) {
        const failure = fault.failManifestWrite?.() ?? null;
        if (failure) throw failure;
      }
      const failure = fault.failWrite?.(filePath) ?? null;
      if (failure) throw failure;
      writes.push(filePath);
      const corrupted = fault.corruptWrite?.(filePath, content) ?? null;
      await nodeFs.writeFile(filePath, corrupted ?? content);
    },
    async unlink(filePath) {
      const failure = fault.failUnlink?.(filePath) ?? null;
      if (failure) throw failure;
      unlinks.push(filePath);
      await nodeFs.unlink(filePath);
    },
  };
  return { fs, writes, unlinks };
}

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error("expected the mirror run to fail, but it resolved successfully");
}

function readMirrored(targetDir: string, relativePath: string): Promise<string> {
  return readText(join(targetDir, relativePath));
}

describe("runMarkdownEscapeMirror real desktop directory writes", () => {
  test("writes all six documents, then only the single changed document, keeping disk and manifest identical", async () => {
    const targetDir = createTempDir("inkade-mirror-six-");
    const fs = createNodeMirrorFileSystem();
    const docs = makeSixDocs();
    const paths = expectedPaths(docs);

    const first = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });

    expect(first.documentCount).toBe(6);
    expect(first.writtenFiles).toHaveLength(6);
    for (const doc of docs) {
      const relativePath = paths.get(doc.id);
      expect(relativePath).toBeDefined();
      expect(await readMirrored(targetDir, relativePath!)).toContain(`# ${doc.title}`);
    }
    const manifestAfterFirst = JSON.parse(await readManifestRaw(targetDir)) as {
      version?: number;
      documentCount: number;
    };
    expect(manifestAfterFirst.version).toBe(2);
    expect(manifestAfterFirst.documentCount).toBe(6);

    const changedDoc = makeDoc(docs[2]!.id, docs[2]!.title, {
      contentMarkdown: "# Doc 2\n\nEdited body after the first mirror run\n",
      updatedAt: "2026-12-07T02:00:00.000Z",
      version: 2,
    });
    const secondDocs = docs.map((doc) => (doc.id === changedDoc.id ? changedDoc : doc));

    const second = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(secondDocs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T02:05:00.000Z",
    });

    expect(second.writtenFiles).toEqual([paths.get(changedDoc.id)!]);
    expect(second.skippedFiles).toHaveLength(5);
    expect(second.removedFiles).toEqual([]);
    // The manifest must never claim documents the directory does not actually contain.
    const filesOnDisk = readdirSync(join(targetDir, "notes")).filter((name) => name.endsWith(".md"));
    expect(filesOnDisk).toHaveLength(6);
    expect(await readMirrored(targetDir, paths.get(changedDoc.id)!)).toContain(
      "Edited body after the first mirror run",
    );
    const manifestAfterSecond = JSON.parse(await readManifestRaw(targetDir)) as {
      documentCount: number;
      sha256ByDocId: Record<string, string>;
    };
    expect(manifestAfterSecond.documentCount).toBe(6);
    expect(Object.keys(manifestAfterSecond.sha256ByDocId)).toHaveLength(6);
    expect(manifestAfterSecond.sha256ByDocId[changedDoc.id]).toBe(
      sha256Hex(await readMirrored(targetDir, paths.get(changedDoc.id)!)),
    );
  });

  test("removes deleted and renamed managed files while never touching unmanaged user files", async () => {
    const targetDir = createTempDir("inkade-mirror-managed-");
    const fs = createNodeMirrorFileSystem();
    const docs = [
      makeDoc("doc_keep_11111111", "Keep Me"),
      makeDoc("doc_rename_22222222", "Old Name"),
      makeDoc("doc_drop_33333333", "Drop Me"),
      makeDoc("doc_move_44444444", "Move Me", { spaceId: "spc_lab" }),
    ];
    const paths = expectedPaths(docs);
    const userFile = join(targetDir, "notes", "user-custom.md");
    mkdirSync(join(targetDir, "notes"), { recursive: true });
    writeFileSync(userFile, "# user custom notes\n");
    writeFileSync(join(targetDir, "notes", "notes.txt"), "third party notes\n");

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });

    const renamed = makeDoc("doc_rename_22222222", "New Name");
    const moved = makeDoc("doc_move_44444444", "Move Me", {
      spaceId: "spc_notes",
      updatedAt: "2026-12-07T03:00:00.000Z",
      version: 2,
    });
    const nextDocs = [docs[0]!, renamed, moved];
    const nextPaths = expectedPaths(nextDocs);

    const result = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(nextDocs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T03:05:00.000Z",
    });

    expect(existsSync(join(targetDir, paths.get("doc_drop_33333333")!))).toBe(false);
    expect(existsSync(join(targetDir, paths.get("doc_rename_22222222")!))).toBe(false);
    expect(existsSync(join(targetDir, paths.get("doc_move_44444444")!))).toBe(false);
    expect(await readMirrored(targetDir, nextPaths.get("doc_rename_22222222")!)).toContain("New Name");
    expect(await readMirrored(targetDir, nextPaths.get("doc_move_44444444")!)).toContain("Move Me");
    expect(result.removedFiles).toHaveLength(3);
    // Unmanaged third-party files survive every mirror run untouched.
    expect(await readText(userFile)).toBe("# user custom notes\n");
    expect(await readText(join(targetDir, "notes", "notes.txt"))).toBe("third party notes\n");
    expect(result.conflicts).toEqual([]);
  });

  test("preserves externally edited mirror files instead of silently overwriting or deleting them", async () => {
    const targetDir = createTempDir("inkade-mirror-external-");
    const fs = createNodeMirrorFileSystem();
    const docs = [makeDoc("doc_ext_11111111", "Externally Edited"), makeDoc("doc_ext_22222222", "Plain")];
    const paths = expectedPaths(docs);

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });

    const editedPath = paths.get("doc_ext_11111111")!;
    writeFileSync(join(targetDir, editedPath), "# hand edited outside Inkade\n");

    const updated = makeDoc("doc_ext_11111111", "Externally Edited", {
      contentMarkdown: "# Externally Edited\n\nWorkspace side update\n",
      updatedAt: "2026-12-07T04:00:00.000Z",
      version: 3,
    });
    const result = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([updated, docs[1]!]),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T04:05:00.000Z",
    });

    expect(await readMirrored(targetDir, editedPath)).toBe("# hand edited outside Inkade\n");
    expect(result.writtenFiles).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({
      documentId: "doc_ext_11111111",
      relativePath: editedPath,
      reason: "external-modification",
    });
    const manifest = JSON.parse(await readManifestRaw(targetDir)) as {
      conflicts: readonly { documentId: string; reason: string }[];
      sha256ByDocId: Record<string, string>;
    };
    expect(manifest.conflicts).toHaveLength(1);
    // The manifest keeps describing what Inkade actually wrote, never the preserved edit.
    expect(manifest.sha256ByDocId["doc_ext_11111111"]).toBe(
      sha256Hex(renderMirrorDocuments({ documents: [docs[0]!], spaces: SPACES })[0]!.content),
    );
    expect(manifest.sha256ByDocId["doc_ext_11111111"]).not.toBe(
      sha256Hex(await readText(join(targetDir, editedPath))),
    );

    // A later delete of the externally edited document must also leave the file alone.
    const deleteRun = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docs[1]!]),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T04:10:00.000Z",
    });
    expect(existsSync(join(targetDir, editedPath))).toBe(true);
    expect(deleteRun.removedFiles).toEqual([]);
    expect(deleteRun.conflicts[0]).toMatchObject({
      relativePath: editedPath,
      reason: "external-modification",
    });
  });

  test("never overwrites an unmanaged file that already occupies a target document path", async () => {
    const targetDir = createTempDir("inkade-mirror-unmanaged-");
    const fs = createNodeMirrorFileSystem();
    const docs = [makeDoc("doc_um_11111111", "Taken Path")];
    const paths = expectedPaths(docs);
    mkdirSync(join(targetDir, "notes"), { recursive: true });
    const occupied = join(targetDir, paths.get("doc_um_11111111")!);
    writeFileSync(occupied, "# user owned file\n");

    const result = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });

    expect(await readText(occupied)).toBe("# user owned file\n");
    expect(result.writtenFiles).toEqual([]);
    expect(result.conflicts[0]?.reason).toBe("unmanaged-path");
    const manifest = JSON.parse(await readManifestRaw(targetDir)) as {
      sha256ByDocId: Record<string, string>;
    };
    expect(manifest.sha256ByDocId["doc_um_11111111"]).toBeUndefined();
  });

  test("aborts on EACCES/ENOSPC write failures and never advances the manifest", async () => {
    const targetDir = createTempDir("inkade-mirror-eacces-");
    const cleanFs = createNodeMirrorFileSystem();
    const docs = makeSixDocs();
    const paths = expectedPaths(docs);

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    const manifestBefore = await readManifestRaw(targetDir);

    const failingDoc = docs[3]!;
    const failingPath = join(targetDir, paths.get(failingDoc.id)!);
    const nextDocs = docs.map((doc) =>
      makeDoc(doc.id, doc.title, {
        contentMarkdown: `# ${doc.title}\n\nRecovered body\n`,
        updatedAt: "2026-12-07T05:00:00.000Z",
        version: 2,
      }),
    );

    const eacces = createFaultyMirrorFs({
      failWrite: (absolutePath) =>
        absolutePath === failingPath ? errnoError("EACCES", "permission denied") : null,
    });
    const deniedError = await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve(nextDocs),
        spaces: SPACES,
        fs: eacces.fs,
        targetDir,
        nowIso: () => "2026-12-07T05:05:00.000Z",
      }),
    );
    expect(deniedError).toBeInstanceOf(MarkdownMirrorOperationError);
    expect((deniedError as MarkdownMirrorOperationError).code).toBe("EACCES");
    expect(await readManifestRaw(targetDir)).toBe(manifestBefore);

    const enospc = createFaultyMirrorFs({
      failManifestWrite: () => errnoError("ENOSPC", "no space left on device"),
    });
    const diskFullError = await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve(nextDocs),
        spaces: SPACES,
        fs: enospc.fs,
        targetDir,
        nowIso: () => "2026-12-07T05:06:00.000Z",
      }),
    );
    expect(diskFullError).toBeInstanceOf(MarkdownMirrorOperationError);
    expect((diskFullError as MarkdownMirrorOperationError).code).toBe("ENOSPC");
    expect(await readManifestRaw(targetDir)).toBe(manifestBefore);

    // Once the directory is writable again the next run completes every pending change.
    const recovered = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(nextDocs),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T05:10:00.000Z",
    });
    expect(recovered.documentCount).toBe(6);
    for (const doc of nextDocs) {
      expect(await readMirrored(targetDir, paths.get(doc.id)!)).toContain("Recovered body");
    }
    const recoveredManifest = JSON.parse(await readManifestRaw(targetDir)) as {
      documentCount: number;
      sha256ByDocId: Record<string, string>;
    };
    expect(recoveredManifest.documentCount).toBe(6);
    for (const doc of nextDocs) {
      const relativePath = paths.get(doc.id)!;
      expect(recoveredManifest.sha256ByDocId[doc.id]).toBe(
        sha256Hex(await readMirrored(targetDir, relativePath)),
      );
    }
  });

  test("verifies every write by reading the file back and aborts on a hash mismatch", async () => {
    const targetDir = createTempDir("inkade-mirror-verify-");
    const cleanFs = createNodeMirrorFileSystem();
    const docs = [makeDoc("doc_v_11111111", "Verified"), makeDoc("doc_v_22222222", "Also Verified")];
    const paths = expectedPaths(docs);
    const truncatedTarget = join(targetDir, paths.get("doc_v_22222222")!);

    const faulty = createFaultyMirrorFs({
      corruptWrite: (absolutePath, content) =>
        absolutePath === truncatedTarget ? content.slice(0, 12) : null,
    });
    const error = await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve(docs),
        spaces: SPACES,
        fs: faulty.fs,
        targetDir,
        nowIso: () => "2026-12-07T06:00:00.000Z",
      }),
    );
    expect(error).toBeInstanceOf(MarkdownMirrorOperationError);
    expect((error as MarkdownMirrorOperationError).operation).toBe("verify");
    expect(existsSync(join(targetDir, MIRROR_MANIFEST_FILENAME))).toBe(false);

    const recovered = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T06:05:00.000Z",
    });
    expect(recovered.documentCount).toBe(2);
    for (const doc of docs) {
      expect(await readMirrored(targetDir, paths.get(doc.id)!)).toContain(`# ${doc.title}`);
    }
  });

  test("aborts without advancing the manifest when a managed file cannot be deleted", async () => {
    const targetDir = createTempDir("inkade-mirror-unlink-");
    const cleanFs = createNodeMirrorFileSystem();
    const docs = [makeDoc("doc_d_11111111", "Stays"), makeDoc("doc_d_22222222", "Deleted")];
    const paths = expectedPaths(docs);

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    const manifestBefore = await readManifestRaw(targetDir);
    const deleteTarget = join(targetDir, paths.get("doc_d_22222222")!);

    const faulty = createFaultyMirrorFs({
      failUnlink: (absolutePath) =>
        absolutePath === deleteTarget ? errnoError("EACCES", "permission denied") : null,
    });
    const error = await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve([docs[0]!]),
        spaces: SPACES,
        fs: faulty.fs,
        targetDir,
        nowIso: () => "2026-12-07T07:00:00.000Z",
      }),
    );
    expect(error).toBeInstanceOf(MarkdownMirrorOperationError);
    expect((error as MarkdownMirrorOperationError).operation).toBe("unlink");
    expect(existsSync(deleteTarget)).toBe(true);
    expect(await readManifestRaw(targetDir)).toBe(manifestBefore);

    const recovered = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docs[0]!]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T07:05:00.000Z",
    });
    expect(existsSync(deleteTarget)).toBe(false);
    expect(recovered.removedFiles).toEqual([paths.get("doc_d_22222222")!]);
  });

  test("keeps the old managed file when the renamed target cannot be written", async () => {
    const targetDir = createTempDir("inkade-mirror-rename-fail-");
    const cleanFs = createNodeMirrorFileSystem();
    const docs = [makeDoc("doc_r_11111111", "Original Name")];
    const originalPath = expectedPaths(docs).get("doc_r_11111111")!;

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    const manifestBefore = await readManifestRaw(targetDir);
    const renamedDocs = [makeDoc("doc_r_11111111", "Renamed Title")];
    const renamedPath = expectedPaths(renamedDocs).get("doc_r_11111111")!;
    expect(renamedPath).not.toBe(originalPath);

    const faulty = createFaultyMirrorFs({
      failWrite: (absolutePath) =>
        absolutePath === join(targetDir, renamedPath) ? errnoError("ENOSPC", "no space") : null,
    });
    const error = await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve(renamedDocs),
        spaces: SPACES,
        fs: faulty.fs,
        targetDir,
        nowIso: () => "2026-12-07T08:00:00.000Z",
      }),
    );
    expect(error).toBeInstanceOf(MarkdownMirrorOperationError);
    expect(await readMirrored(targetDir, originalPath)).toContain("Original Name");
    expect(existsSync(join(targetDir, renamedPath))).toBe(false);
    expect(await readManifestRaw(targetDir)).toBe(manifestBefore);

    const recovered = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(renamedDocs),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T08:05:00.000Z",
    });
    expect(existsSync(join(targetDir, originalPath))).toBe(false);
    expect(await readMirrored(targetDir, renamedPath)).toContain("Renamed Title");
    expect(recovered.removedFiles).toEqual([originalPath]);
  });

  test("reports conflicts without claiming a successful mirror when documents render identical", async () => {
    const targetDir = createTempDir("inkade-mirror-idempotent-");
    const fs = createNodeMirrorFileSystem();
    const docs = makeSixDocs();
    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T09:00:00.000Z",
    });
    const repeat: MarkdownMirrorRunResult = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve(docs),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T09:05:00.000Z",
    });
    expect(repeat.writtenFiles).toEqual([]);
    expect(repeat.skippedFiles).toHaveLength(6);
    expect(repeat.removedFiles).toEqual([]);
    expect(repeat.conflicts).toEqual([]);
  });

  test("ignores non-string or invalid sha256ByDocId entries in previous manifest instead of trusting them", async () => {
    const targetDir = createTempDir("inkade-mirror-bad-sha-");
    const fs = createNodeMirrorFileSystem();
    const doc = makeDoc("doc_badsha_11111111", "Bad Sha");
    const shortDoc = makeDoc("doc_short_22222222", "Short Sha");
    const paths = expectedPaths([doc, shortDoc]);
    const relPath = paths.get(doc.id)!;
    const shortRelPath = paths.get(shortDoc.id)!;
    const occupied = join(targetDir, relPath);
    const shortOccupied = join(targetDir, shortRelPath);
    mkdirSync(join(targetDir, "notes"), { recursive: true });
    writeFileSync(occupied, "# user owned content\n");
    writeFileSync(shortOccupied, "# user owned short\n");

    // Seed a manifest whose sha256ByDocId holds non-string, empty, and non-sha256 strings.
    writeFileSync(
      join(targetDir, MIRROR_MANIFEST_FILENAME),
      JSON.stringify({
        version: MIRROR_MANIFEST_VERSION,
        mirroredAt: NOW,
        documentCount: 3,
        sha256ByDocId: {
          [doc.id]: 12345,
          [shortDoc.id]: "deadbeef",
          doc_empty: "",
        },
        relativePathByDocId: {
          [doc.id]: relPath,
          [shortDoc.id]: shortRelPath,
        },
        conflicts: [],
      }),
    );

    const result = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([doc, shortDoc]),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T10:00:00.000Z",
    });

    // Because the manifest hashes were invalid, neither doc may be treated as managed
    // (must report unmanaged-path conflicts and leave existing files untouched).
    expect(await readText(occupied)).toBe("# user owned content\n");
    expect(await readText(shortOccupied)).toBe("# user owned short\n");
    expect(result.writtenFiles).toEqual([]);
    expect(result.conflicts).toEqual([
      {
        documentId: doc.id,
        relativePath: relPath,
        reason: "unmanaged-path",
      },
      {
        documentId: shortDoc.id,
        relativePath: shortRelPath,
        reason: "unmanaged-path",
      },
    ]);
    expect(result.manifest.sha256ByDocId[doc.id]).toBeUndefined();
    expect(result.manifest.sha256ByDocId[shortDoc.id]).toBeUndefined();
    expect(result.manifest.sha256ByDocId["doc_empty"]).toBeUndefined();
  });

  test("rejects corrupt journal JSON and journals with invalid mirroredAt without authorizing overwrites", async () => {
    const targetDir = createTempDir("inkade-mirror-bad-journal-");
    const fs = createNodeMirrorFileSystem();
    const doc = makeDoc("doc_jrn_11111111", "Journal Guard");
    const rendered = renderMirrorDocuments({ documents: [doc], spaces: SPACES })[0]!;
    const occupied = join(targetDir, rendered.relativePath);
    mkdirSync(join(targetDir, "notes"), { recursive: true });
    writeFileSync(occupied, "# user file must survive\n");

    // 1. Corrupt JSON journal must fail closed and never authorize overwriting.
    writeFileSync(join(targetDir, MIRROR_JOURNAL_FILENAME), "{corrupt json");
    const corruptRun = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([doc]),
      spaces: SPACES,
      fs,
      targetDir,
      nowIso: () => "2026-12-07T10:05:00.000Z",
    });
    expect(await readText(occupied)).toBe("# user file must survive\n");
    expect(corruptRun.writtenFiles).toEqual([]);
    expect(corruptRun.conflicts).toEqual([
      {
        documentId: doc.id,
        relativePath: rendered.relativePath,
        reason: "unmanaged-path",
      },
    ]);

    // 2. Journal with non-string or empty mirroredAt must also be rejected (never authorize overwrite).
    for (const badMirroredAt of [123, null, "", "   "]) {
      writeFileSync(
        join(targetDir, MIRROR_JOURNAL_FILENAME),
        JSON.stringify({
          version: 1,
          mirroredAt: badMirroredAt,
          files: {
            [doc.id]: {
              path: rendered.relativePath,
              sha256: rendered.sha256,
            },
          },
        }),
      );
      const badRun = await runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve([doc]),
        spaces: SPACES,
        fs,
        targetDir,
        nowIso: () => "2026-12-07T10:10:00.000Z",
      });
      expect(await readText(occupied)).toBe("# user file must survive\n");
      expect(badRun.writtenFiles).toEqual([]);
      expect(badRun.conflicts).toEqual([
        {
          documentId: doc.id,
          relativePath: rendered.relativePath,
          reason: "unmanaged-path",
        },
      ]);
    }
  });

  test("createScheduledMarkdownMirror isolates synchronous throws from options.onError without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const mirrorFailure = new Error("mirror disk boom");
    const callbackFailure = new Error("onError listener boom");
    let attempts = 0;
    const scheduler = createScheduledMarkdownMirror({
      intervalMs: 15,
      runMirror: () => {
        attempts += 1;
        if (attempts === 1) return Promise.reject(mirrorFailure);
        return Promise.resolve("recovered");
      },
      onError: () => {
        throw callbackFailure;
      },
    });
    try {
      scheduler.start();
      await new Promise((resolve) => setTimeout(resolve, 65));
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(scheduler.isRunning()).toBe(false);
      // Second run succeeded and cleared lastError; waitForIdle stays clean.
      await scheduler.waitForIdle?.();
      expect(scheduler.getLastError()).toBeNull();
      expect(unhandled).toHaveLength(0);
    } finally {
      scheduler.stop();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("retains recovery journal on manifest ENOSPC so a subsequent V3 sync advances while protecting external edits", async () => {
    const targetDir = createTempDir("inkade-mirror-journal-v3-");
    const cleanFs = createNodeMirrorFileSystem();
    const docV1 = makeDoc("doc_jv3_11111111", "Journaled Note", {
      contentMarkdown: "# V1\n",
      version: 1,
    });
    const relPath = expectedPaths([docV1]).get(docV1.id)!;
    const diskPath = join(targetDir, relPath);
    const journalPath = join(targetDir, MIRROR_JOURNAL_FILENAME);

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docV1]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    const manifestV1 = await readManifestRaw(targetDir);

    const docV2 = makeDoc(docV1.id, docV1.title, {
      contentMarkdown: "# V2\n",
      updatedAt: "2026-12-07T02:00:00.000Z",
      version: 2,
    });
    const enospc = createFaultyMirrorFs({
      failManifestWrite: () => errnoError("ENOSPC", "no space left on device"),
    });
    const err = await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve([docV2]),
        spaces: SPACES,
        fs: enospc.fs,
        targetDir,
        nowIso: () => "2026-12-07T02:00:00.000Z",
      }),
    );
    expect(err).toBeInstanceOf(MarkdownMirrorOperationError);
    expect((err as MarkdownMirrorOperationError).code).toBe("ENOSPC");
    expect(await readText(diskPath)).toContain("# V2");
    expect(await readManifestRaw(targetDir)).toBe(manifestV1);
    expect(existsSync(journalPath)).toBe(true);

    // Editing to V3 immediately after manifest ENOSPC must recover using the retained V2 journal.
    const docV3 = makeDoc(docV1.id, docV1.title, {
      contentMarkdown: "# V3\n",
      updatedAt: "2026-12-07T03:00:00.000Z",
      version: 3,
    });
    const run3 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docV3]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T03:00:00.000Z",
    });
    expect(run3.conflicts).toEqual([]);
    expect(run3.writtenFiles).toEqual([relPath]);
    const v3Disk = await readText(diskPath);
    expect(v3Disk).toContain("# V3");
    expect(run3.manifest.sha256ByDocId[docV1.id]).toBe(sha256Hex(v3Disk));
    expect(existsSync(journalPath)).toBe(false);

    // A genuine user edit outside Inkade (without matching journal) must remain protected.
    writeFileSync(diskPath, "# user manual edit\n", "utf8");
    const docV4 = makeDoc(docV1.id, docV1.title, {
      contentMarkdown: "# V4\n",
      updatedAt: "2026-12-07T04:00:00.000Z",
      version: 4,
    });
    const run4 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docV4]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T04:00:00.000Z",
    });
    expect(run4.conflicts).toEqual([
      { documentId: docV1.id, relativePath: relPath, reason: "external-modification" },
    ]);
    expect(await readText(diskPath)).toBe("# user manual edit\n");

    // If a user edits the file after an interrupted manifest write (disk sha != journal sha), protect it.
    const enospc2 = createFaultyMirrorFs({
      failManifestWrite: () => errnoError("ENOSPC", "no space left on device"),
    });
    const docV5 = makeDoc("doc_jv5_22222222", "Post Interrupt Edit", {
      contentMarkdown: "# V5\n",
      version: 1,
    });
    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docV5]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T05:00:00.000Z",
    });
    const docV6 = makeDoc(docV5.id, docV5.title, {
      contentMarkdown: "# V6\n",
      version: 2,
    });
    await captureError(() =>
      runMarkdownEscapeMirror({
        pullAllDocuments: () => Promise.resolve([docV6]),
        spaces: SPACES,
        fs: enospc2.fs,
        targetDir,
        nowIso: () => "2026-12-07T05:01:00.000Z",
      }),
    );
    const v5RelPath = expectedPaths([docV5]).get(docV5.id)!;
    const v5DiskPath = join(targetDir, v5RelPath);
    writeFileSync(v5DiskPath, "# user edited after interrupt\n", "utf8");
    const docV7 = makeDoc(docV5.id, docV5.title, {
      contentMarkdown: "# V7\n",
      version: 3,
    });
    const run7 = await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docV7]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T05:02:00.000Z",
    });
    expect(run7.conflicts).toContainEqual({
      documentId: docV5.id,
      relativePath: v5RelPath,
      reason: "external-modification",
    });
    expect(await readText(v5DiskPath)).toBe("# user edited after interrupt\n");
  });

  test("truncates long Emoji mirror segments on Unicode code-point boundaries without U+FFFD or lone surrogates", async () => {
    const targetDir = createTempDir("inkade-mirror-emoji-seg-");
    const cleanFs = createNodeMirrorFileSystem();
    const docs = [
      makeDoc("doc_2234567890", `${"a".repeat(79)}🚀tail`),
      makeDoc("doc_3334567890", "🚀".repeat(60)),
    ];
    const rendered = renderMirrorDocuments({ documents: docs, spaces: SPACES });
    for (const file of rendered) {
      expect(file.relativePath).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(file.relativePath).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      expect(file.relativePath).not.toContain("\uFFFD");
      expect(Buffer.from(file.relativePath, "utf8").toString("utf8")).toBe(file.relativePath);
    }

    await runMarkdownEscapeMirror({
      pullAllDocuments: () => Promise.resolve([docs[0]!]),
      spaces: SPACES,
      fs: cleanFs,
      targetDir,
      nowIso: () => "2026-12-07T06:00:00.000Z",
    });
    const diskFiles = readdirSync(join(targetDir, "notes"));
    expect(diskFiles).toEqual([rendered[0]!.relativePath.split("/").pop()!]);
    expect(diskFiles[0]).not.toContain("\uFFFD");
  });
});
