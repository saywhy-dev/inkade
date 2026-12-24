import {
  isPlainRecord,
  isoTimestampSchema,
  type ImportManifestDiagnostic,
} from "@inkade/core";
import { recordImportDiagnostic } from "../diagnostics.ts";
import type { OutlineNodeTimestamp, ZipEntryFile } from "../types.ts";

const INKADE_OUTLINE_NODES_PATH = "_inkade/outline-nodes.json" as const;

export interface InkadeOutlineNodesManifest {
  readonly idsByDocumentPath: ReadonlyMap<string, readonly string[]>;
  readonly timestampsByDocumentPath: ReadonlyMap<
    string,
    Readonly<Record<string, OutlineNodeTimestamp>>
  >;
}

function isValidOutlineTimestamp(value: unknown): value is string {
  return typeof value === "string" && isoTimestampSchema.safeParse(value).success;
}

export function readInkadeOutlineNodesManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): InkadeOutlineNodesManifest {
  const bytes = entries.find((entry) => entry.path === INKADE_OUTLINE_NODES_PATH)?.bytes;
  const idsByDocumentPath = new Map<string, readonly string[]>();
  const timestampsByDocumentPath = new Map<
    string,
    Readonly<Record<string, OutlineNodeTimestamp>>
  >();
  if (!bytes) return { idsByDocumentPath, timestampsByDocumentPath };
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawDocs = isPlainRecord(parsed) ? parsed.documents : parsed;
    if (!isPlainRecord(rawDocs)) {
      throw new Error("expected documents map");
    }
    for (const [documentPath, rawIds] of Object.entries(rawDocs)) {
      if (!Array.isArray(rawIds)) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_OUTLINE_NODES_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: documentPath,
          message: `Invalid outline node manifest entry for "${documentPath}": expected an array of node IDs.`,
        });
        continue;
      }
      const ids: string[] = [];
      for (let index = 0; index < rawIds.length; index += 1) {
        const id: unknown = rawIds[index];
        if (typeof id === "string" && id.trim().length > 0) ids.push(id);
        else {
          recordImportDiagnostic(diagnostics, warnings, {
            manifestPath: INKADE_OUTLINE_NODES_PATH,
            severity: "error",
            code: "invalid_entry",
            entryPath: documentPath,
            message: `Invalid outline node ID at "${documentPath}"[${index}].`,
          });
        }
      }
      if (ids.length > 0) idsByDocumentPath.set(documentPath, ids);
    }

    const rawTimestamps = isPlainRecord(parsed) ? parsed.nodeTimestamps : undefined;
    if (rawTimestamps !== undefined && !isPlainRecord(rawTimestamps)) {
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_OUTLINE_NODES_PATH,
        severity: "error",
        code: "invalid_entry",
        entryPath: "_inkade/outline-nodes.json#nodeTimestamps",
        message: "Invalid outline node timestamps map: expected an object keyed by document path.",
      });
    } else if (isPlainRecord(rawTimestamps)) {
      for (const [documentPath, rawNodes] of Object.entries(rawTimestamps)) {
        if (!isPlainRecord(rawNodes)) {
          recordImportDiagnostic(diagnostics, warnings, {
            manifestPath: INKADE_OUTLINE_NODES_PATH,
            severity: "error",
            code: "invalid_entry",
            entryPath: documentPath,
            message: `Invalid outline node timestamp entry for "${documentPath}": expected an object keyed by node ID.`,
          });
          continue;
        }
        const clean: Record<string, OutlineNodeTimestamp> = {};
        for (const [nodeId, rawEntry] of Object.entries(rawNodes)) {
          const createdAt = isPlainRecord(rawEntry) ? rawEntry.createdAt : undefined;
          const updatedAt = isPlainRecord(rawEntry) ? rawEntry.updatedAt : undefined;
          if (!isValidOutlineTimestamp(createdAt) || !isValidOutlineTimestamp(updatedAt)) {
            recordImportDiagnostic(diagnostics, warnings, {
              manifestPath: INKADE_OUTLINE_NODES_PATH,
              severity: "error",
              code: "invalid_entry",
              entryPath: `${documentPath}#${nodeId}`,
              message: `Ignored invalid outline node timestamps for "${documentPath}#${nodeId}".`,
            });
            continue;
          }
          clean[nodeId] = { createdAt, updatedAt };
        }
        if (Object.keys(clean).length > 0) timestampsByDocumentPath.set(documentPath, clean);
      }
    }
    return { idsByDocumentPath, timestampsByDocumentPath };
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_OUTLINE_NODES_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Ignored malformed Inkade outline node manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { idsByDocumentPath, timestampsByDocumentPath };
  }
}
