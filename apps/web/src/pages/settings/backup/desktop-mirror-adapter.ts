import { sha256Hex } from "@inkade/core";
import {
  renderMirrorDocuments,
  type MarkdownMirrorDocument,
  type MarkdownMirrorSpace,
} from "@inkade/desktop/bridge";
import type { Space } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { saveBlob } from "@inkade/ui";
import { strToU8, zipSync } from "fflate";
import { z } from "zod";
import { collectMirrorDocuments, toMirrorSpaces } from "../../../features/desktop/mirror-documents.ts";
import { readLocalStorageJson, writeLocalStorageJson } from "../../../lib/storage.ts";
import { assertNamespaceNotSupersededByStorageMigration } from "../../../lib/sync-runtime/web-storage-migration-guard.ts";
import {
  resolveWebMirrorExportBaselineStorageKey,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX,
  type WebMirrorExportBaselineScope,
} from "../../../lib/web-mirror-export-baseline-keys.ts";

export {
  resolveWebMirrorExportBaselineStorageKey,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX,
  type WebMirrorExportBaselineScope,
};

const WEB_MIRROR_EXPORT_MANIFEST_FILENAME = "_inkade-web-export-manifest.json";

export type WebMirrorExportMode = "full" | "incremental";

export interface WebMirrorExportFileEntry {
  readonly path: string;
  readonly documentId: string;
  readonly sha256: string;
  readonly byteLength: number;
}

/**
 * Machine-readable receipt carried inside every Web export ZIP. A package with only changed
 * files is marked `incremental` and always names its baseline and every deleted path; a package
 * that claims `full` always contains every listed file.
 */
export interface WebMirrorExportManifest {
  readonly manifestVersion: 1;
  readonly kind: "inkade-markdown-export";
  readonly scope: "markdown-only";
  readonly mode: WebMirrorExportMode;
  readonly seq: number;
  readonly baseManifestSha256: string | null;
  readonly exportedAt: string;
  readonly documentCount: number;
  readonly completeness: "complete";
  readonly deletedPaths: readonly string[];
  readonly files: readonly WebMirrorExportFileEntry[];
}

export interface WebMirrorExportBaseline {
  readonly seq: number;
  readonly manifestSha256: string;
  readonly exportedAt: string;
  readonly fileSha256ByPath: Readonly<Record<string, string>>;
  readonly manifest: WebMirrorExportManifest;
}

export interface WebMirrorExportPackage {
  readonly mode: WebMirrorExportMode;
  readonly seq: number;
  readonly changed: boolean;
  readonly manifest: WebMirrorExportManifest;
  readonly manifestSha256: string;
  readonly archiveBytes: Uint8Array | null;
  readonly baseline: WebMirrorExportBaseline;
  /** True when a ZIP payload was produced and handed to the browser download helper. */
  readonly downloaded: boolean;
}

const WEB_MIRROR_EXPORT_MANIFEST_SCHEMA: z.ZodType<WebMirrorExportManifest> = z.object({
  manifestVersion: z.literal(1),
  kind: z.literal("inkade-markdown-export"),
  scope: z.literal("markdown-only"),
  mode: z.enum(["full", "incremental"]),
  seq: z.number(),
  baseManifestSha256: z.string().nullable(),
  exportedAt: z.string(),
  documentCount: z.number(),
  completeness: z.literal("complete"),
  deletedPaths: z.array(z.string()),
  files: z.array(
    z.object({
      path: z.string(),
      documentId: z.string(),
      sha256: z.string(),
      byteLength: z.number(),
    }),
  ),
});

const WEB_MIRROR_EXPORT_BASELINE_SCHEMA = z.object({
  seq: z.number().int(),
  manifestSha256: z.string(),
  exportedAt: z.string().optional(),
  fileSha256ByPath: z.record(z.string(), z.string()),
  manifest: WEB_MIRROR_EXPORT_MANIFEST_SCHEMA,
});

export function readWebMirrorExportBaseline(
  scope?: WebMirrorExportBaselineScope | null,
): WebMirrorExportBaseline | null {
  const key = resolveWebMirrorExportBaselineStorageKey(scope);
  if (key === null) return null;
  const parsed = WEB_MIRROR_EXPORT_BASELINE_SCHEMA.safeParse(readLocalStorageJson(key));
  if (!parsed.success) return null;
  return {
    ...parsed.data,
    exportedAt: parsed.data.exportedAt ?? parsed.data.manifest.exportedAt,
  };
}

export function writeWebMirrorExportBaseline(
  baseline: WebMirrorExportBaseline,
  scope?: WebMirrorExportBaselineScope | null,
): void {
  const namespace = scope?.namespace?.trim();
  if (namespace) {
    assertNamespaceNotSupersededByStorageMigration(namespace);
  }
  const key = resolveWebMirrorExportBaselineStorageKey(scope);
  if (key === null) return;
  writeLocalStorageJson(key, baseline);
}

/**
 * Builds a verifiable Markdown export without any pretense of a local directory mirror.
 * `full` packages contain every document; `incremental` packages carry an explicit baseline
 * hash, sequence number, complete deletion list, and only the changed files.
 */
export function buildWebMarkdownExport(input: {
  readonly documents: readonly MarkdownMirrorDocument[];
  readonly spaces: readonly MarkdownMirrorSpace[];
  readonly mode: WebMirrorExportMode;
  readonly baseline?: WebMirrorExportBaseline | null | undefined;
  readonly nowIso?: (() => string) | undefined;
}): WebMirrorExportPackage {
  const baseline = input.mode === "incremental" ? (input.baseline ?? null) : null;
  const effectiveMode: WebMirrorExportMode = baseline === null ? "full" : "incremental";
  const nowIso = input.nowIso ?? (() => new Date().toISOString());
  const rendered = renderMirrorDocuments({ documents: input.documents, spaces: input.spaces });
  const files: WebMirrorExportFileEntry[] = rendered
    .map((file) => ({
      path: file.relativePath,
      documentId: file.documentId,
      sha256: file.sha256,
      byteLength: strToU8(file.content).byteLength,
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
  const currentPaths = new Set(files.map((file) => file.path));
  const priorPaths = baseline ? Object.keys(baseline.fileSha256ByPath) : [];
  const deletedPaths = priorPaths.filter((path) => !currentPaths.has(path)).sort();
  const changedFiles = baseline
    ? files.filter((file) => baseline.fileSha256ByPath[file.path] !== file.sha256)
    : files;

  if (baseline !== null && changedFiles.length === 0 && deletedPaths.length === 0) {
    // No archive and no sequence bump: an unchanged run must never claim a local sync happened.
    return {
      mode: "incremental",
      seq: baseline.seq,
      changed: false,
      manifest: baseline.manifest,
      manifestSha256: baseline.manifestSha256,
      archiveBytes: null,
      baseline,
      downloaded: false,
    };
  }

  const seq = (baseline?.seq ?? 0) + 1;
  const manifest: WebMirrorExportManifest = {
    manifestVersion: 1,
    kind: "inkade-markdown-export",
    scope: "markdown-only",
    mode: effectiveMode,
    seq,
    baseManifestSha256: baseline?.manifestSha256 ?? null,
    exportedAt: nowIso(),
    documentCount: rendered.length,
    completeness: "complete",
    deletedPaths,
    files: changedFiles,
  };
  const manifestSha256 = sha256Hex(JSON.stringify(manifest));
  const contentByPath = new Map(rendered.map((file) => [file.relativePath, file.content]));
  const entries: Record<string, Uint8Array> = {};
  for (const file of changedFiles) {
    const content = contentByPath.get(file.path);
    if (content === undefined) {
      // A manifest that lists a document absent from the archive would be a fake mirror.
      throw new Error(`Web Markdown export manifest lists a missing document file: ${file.path}`);
    }
    entries[file.path] = strToU8(content);
  }
  entries[WEB_MIRROR_EXPORT_MANIFEST_FILENAME] = strToU8(`${JSON.stringify(manifest, null, 2)}\n`);
  const zipped = zipSync(entries, { level: 6 });
  const archiveBytes = new Uint8Array(zipped.byteLength);
  archiveBytes.set(zipped);

  const nextBaseline: WebMirrorExportBaseline = {
    seq,
    manifestSha256,
    exportedAt: manifest.exportedAt,
    fileSha256ByPath: Object.fromEntries(files.map((file) => [file.path, file.sha256])),
    manifest,
  };
  return {
    mode: effectiveMode,
    seq,
    changed: true,
    manifest,
    manifestSha256,
    archiveBytes,
    baseline: nextBaseline,
    downloaded: false,
  };
}

/**
 * Exports the current workspace as a verifiable ZIP. The browser has no persistent directory
 * permission, so nothing here writes to disk, prunes files, or schedules background work.
 */
export async function executeWebMarkdownExport(options: {
  readonly client: InkadeClient;
  readonly spaces: readonly Space[];
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly mode?: WebMirrorExportMode | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly scope?: WebMirrorExportBaselineScope | null | undefined;
}): Promise<WebMirrorExportPackage> {
  const mode = options.mode ?? "full";
  const baseline = readWebMirrorExportBaseline(options.scope);
  const documents = await collectMirrorDocuments(options.client, options.replicaStore);
  const built = buildWebMarkdownExport({
    documents,
    spaces: toMirrorSpaces(options.spaces),
    mode,
    baseline,
    nowIso: options.nowIso,
  });

  if (!built.changed || built.archiveBytes === null) return built;

  const stamp = built.manifest.exportedAt.replace(/[^0-9T]/g, "-").slice(0, 20);
  const archiveCopy = new Uint8Array(built.archiveBytes.byteLength);
  archiveCopy.set(built.archiveBytes);
  saveBlob(
    new Blob([archiveCopy], { type: "application/zip" }),
    `inkade-markdown-${built.mode}-v${built.seq}-${stamp}.zip`,
  );
  writeWebMirrorExportBaseline(built.baseline, options.scope);
  return { ...built, downloaded: true };
}
