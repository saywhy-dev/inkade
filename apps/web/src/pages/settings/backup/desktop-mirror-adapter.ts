import type { DocumentRecord, OutlineNode, Space } from "@inkade/core";
import {
  joinMirrorPath,
  runMarkdownEscapeMirror,
  type MarkdownMirrorDocument,
  type MarkdownMirrorRunResult,
  type MirrorFileSystem,
} from "@inkade/desktop/bridge";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { saveBlob } from "@inkade/ui";
import { strToU8, zipSync } from "fflate";
import type { MarkdownMirrorConfigState, MarkdownMirrorIntervalMinutes } from "../../../features/desktop/index.ts";
import { readLocalStorageJson, writeLocalStorageJson } from "../../../lib/storage.ts";

const MIRROR_CONFIG_STORAGE_KEY = "inkade:desktop:markdown-mirror-config:v1";
const MIRROR_FILES_STORAGE_KEY = "inkade:desktop:markdown-mirror-manifest:v1";

export interface PersistedMarkdownMirrorState extends MarkdownMirrorConfigState {
  readonly lastMirroredAt: string | null;
}

const DEFAULT_MIRROR_STATE: PersistedMarkdownMirrorState = {
  enabled: false,
  intervalMinutes: "15",
  targetDir: "inkade-markdown-mirror",
  lastMirroredAt: null,
};

function isIntervalMinutes(value: unknown): value is MarkdownMirrorIntervalMinutes {
  return value === "5" || value === "15" || value === "30" || value === "60";
}

export function readPersistedMirrorState(): PersistedMarkdownMirrorState {
  const saved = readLocalStorageJson<Partial<PersistedMarkdownMirrorState>>(MIRROR_CONFIG_STORAGE_KEY);
  if (!saved || typeof saved !== "object") return DEFAULT_MIRROR_STATE;
  return {
    enabled: typeof saved.enabled === "boolean" ? saved.enabled : DEFAULT_MIRROR_STATE.enabled,
    intervalMinutes: isIntervalMinutes(saved.intervalMinutes)
      ? saved.intervalMinutes
      : DEFAULT_MIRROR_STATE.intervalMinutes,
    targetDir:
      typeof saved.targetDir === "string" && saved.targetDir.trim().length > 0
        ? saved.targetDir
        : DEFAULT_MIRROR_STATE.targetDir,
    lastMirroredAt: typeof saved.lastMirroredAt === "string" ? saved.lastMirroredAt : null,
  };
}

export function writePersistedMirrorState(next: PersistedMarkdownMirrorState): void {
  writeLocalStorageJson(MIRROR_CONFIG_STORAGE_KEY, next);
}

async function collectMirrorDocuments(
  client: InkadeClient,
  replicaStore?: LocalReplicaStore | null,
): Promise<readonly MarkdownMirrorDocument[]> {
  if (replicaStore) {
    const meta = await replicaStore.getMeta();
    if (meta?.bootstrapComplete) {
      const [docs, nodes] = await Promise.all([
        replicaStore.listEntities<DocumentRecord>("document"),
        replicaStore.listEntities<OutlineNode>("outline_node"),
      ]);
      const nodesByDoc = new Map<string, OutlineNode[]>();
      for (const item of nodes) {
        const list = nodesByDoc.get(item.data.documentId) ?? [];
        list.push(item.data);
        nodesByDoc.set(item.data.documentId, list);
      }
      return docs.map((item) => ({
        id: item.data.id,
        title: item.data.title,
        kind: item.data.kind,
        spaceId: item.data.spaceId,
        status: item.data.trashedAt ? "trashed" : "active",
        deletedAt: item.data.trashedAt,
        tags: item.data.tags,
        contentMarkdown: item.data.contentMarkdown,
        contentText: item.data.contentText,
        outlineNodes: item.data.kind === "outline" ? (nodesByDoc.get(item.data.id) ?? []) : undefined,
        updatedAt: item.data.updatedAt,
        version: item.data.version,
      }));
    }
  }

  const summaries = await client.documents.list({ limit: 500 });
  const results: MarkdownMirrorDocument[] = [];
  for (const summary of summaries) {
    const full = await client.documents.get(summary.id);
    const outlineNodes =
      full.kind === "outline" ? await client.outlineNodes.list(full.id) : undefined;
    results.push({
      id: full.id,
      title: full.title,
      kind: full.kind,
      spaceId: full.spaceId,
      status: full.trashedAt ? "trashed" : "active",
      deletedAt: full.trashedAt,
      tags: full.tags,
      contentMarkdown: full.contentMarkdown,
      contentText: full.contentText,
      ...(outlineNodes !== undefined ? { outlineNodes } : {}),
      updatedAt: full.updatedAt,
      version: full.version,
    });
  }
  return results;
}

function createBrowserManifestMirrorFs(targetDir: string): {
  readonly fs: MirrorFileSystem;
  readonly getWrittenArchiveEntries: () => Record<string, Uint8Array>;
} {
  const normalizedTarget = targetDir.replace(/[\\/]+$/, "") || "inkade-markdown-mirror";
  const manifestKey = `${MIRROR_FILES_STORAGE_KEY}:${normalizedTarget}`;
  const manifestPath = joinMirrorPath(normalizedTarget, "_inkade-mirror-manifest.json");
  const files = new Map<string, string>();
  const storedManifest = readLocalStorageJson<string>(manifestKey);
  if (typeof storedManifest === "string") {
    files.set(manifestPath, storedManifest);
  }

  return {
    fs: {
      mkdir: () => Promise.resolve(undefined),
      readFile: (filePath) => Promise.resolve(files.get(filePath) ?? null),
      writeFile: (filePath, content) => {
        files.set(filePath, content);
        if (filePath === manifestPath) {
          writeLocalStorageJson(manifestKey, content);
        }
        return Promise.resolve(undefined);
      },
      unlink: (filePath) => {
        files.delete(filePath);
        return Promise.resolve(undefined);
      },
    },
    getWrittenArchiveEntries: () => {
      const entries: Record<string, Uint8Array> = {};
      const prefix = `${normalizedTarget}/`;
      for (const [absPath, text] of files) {
        const rel = absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath;
        entries[rel] = strToU8(text);
      }
      return entries;
    },
  };
}

/**
 * Executes an incremental Markdown escape mirror using active spaces + replica/server docs
 * and exports updated Markdown files as a clean archive when written in browser contexts.
 */
export async function executeWebMarkdownMirror(options: {
  readonly client: InkadeClient;
  readonly spaces: readonly Space[];
  readonly targetDir: string;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
}): Promise<MarkdownMirrorRunResult> {
  const { client, spaces, targetDir, replicaStore } = options;
  const vfs = createBrowserManifestMirrorFs(targetDir);
  const result = await runMarkdownEscapeMirror({
    targetDir,
    fs: vfs.fs,
    spaces: spaces.map((s) => ({ id: s.id, name: s.name })),
    pullAllDocuments: () => collectMirrorDocuments(client, replicaStore),
  });

  if (result.writtenFiles.length > 0 && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const entries = vfs.getWrittenArchiveEntries();
    const archiveBytes = zipSync(entries, { level: 6 });
    const copy = new Uint8Array(archiveBytes.byteLength);
    copy.set(archiveBytes);
    saveBlob(
      new Blob([copy], { type: "application/zip" }),
      `${targetDir.replace(/[^a-zA-Z0-9._-]+/g, "_") || "inkade-markdown-mirror"}.zip`,
    );
  }

  const prevState = readPersistedMirrorState();
  writePersistedMirrorState({
    ...prevState,
    targetDir,
    lastMirroredAt: result.mirroredAt,
  });
  return result;
}
