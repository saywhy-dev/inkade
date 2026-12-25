import {
  assertNever,
  ignoreExpectedError,
  IMPORT_FORMATS,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
} from "@inkade/core";
import { collectPayloadEntries } from "./payload.ts";
import { parseDocxBundle } from "./parsers/docx.ts";
import { parseHtmlBundle } from "./parsers/html.ts";
import { parseNotionBundle } from "./parsers/notion.ts";
import { parseObsidianBundle } from "./parsers/obsidian.ts";
import { parseReadwiseBundle } from "./parsers/readwise.ts";
import { isStandaloneBlobEntry } from "./standalone-object-zip.ts";
import type { InternalImportPreviewInput, ParsedImportBundle, ZipEntryFile } from "./types.ts";

/**
 * Mobile local-vault backups store attachment blobs under `objects/blobs/<sha256>` and reference
 * them from `_inkade/attachments.json`. Retain only those declared attachment entry paths so
 * standalone-object blobs stay excluded from Markdown parsers while mobile attachments restore.
 */
function collectDeclaredAttachmentEntryPaths(
  entries: readonly ZipEntryFile[],
): ReadonlySet<string> {
  const bytes = entries.find(
    (entry) => entry.path === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  )?.bytes;
  if (!bytes) return new Set();
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object") return new Set();
    const rawAttachments = (parsed as { readonly attachments?: unknown }).attachments;
    if (!Array.isArray(rawAttachments)) return new Set();
    const paths = new Set<string>();
    for (const item of rawAttachments) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { readonly entryPath?: unknown }).entryPath === "string"
      ) {
        paths.add((item as { readonly entryPath: string }).entryPath);
      }
    }
    return paths;
  } catch (err) {
    // Full manifest diagnostics are reported by the Obsidian parser below.
    ignoreExpectedError(err, "parse_invalid");
    return new Set();
  }
}

/**
 * Single entry point of the parse stage: turns a preview/commit payload into one
 * `ParsedImportBundle` regardless of format. The commit stage never looks at raw payload bytes.
 */
export function parseImportBundle(
  input: InternalImportPreviewInput,
  preExtractedEntries?: readonly ZipEntryFile[],
): ParsedImportBundle {
  const rawEntries = preExtractedEntries ?? collectPayloadEntries(input);
  const declaredAttachmentPaths =
    input.format === IMPORT_FORMATS.byKey.Obsidian
      ? collectDeclaredAttachmentEntryPaths(rawEntries)
      : new Set<string>();
  const entries = rawEntries.filter(
    (entry) => !isStandaloneBlobEntry(entry.path) || declaredAttachmentPaths.has(entry.path),
  );
  const defaultTags = input.defaultTags ?? [];

  switch (input.format) {
    case IMPORT_FORMATS.byKey.Obsidian:
      return parseObsidianBundle(entries, defaultTags);
    case IMPORT_FORMATS.byKey.Notion:
      return parseNotionBundle(entries, defaultTags);
    case IMPORT_FORMATS.byKey.Readwise:
      return parseReadwiseBundle(entries, defaultTags);
    case IMPORT_FORMATS.byKey.Html:
      return parseHtmlBundle(entries, defaultTags);
    case IMPORT_FORMATS.byKey.Docx:
      return parseDocxBundle(entries, defaultTags, input.filename?.trim() || "import");
    default:
      return assertNever(input.format, "ImportFormat");
  }
}
