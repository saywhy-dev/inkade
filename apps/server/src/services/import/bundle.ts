import { assertNever, IMPORT_FORMATS, type ImportPreviewInput } from "@inkade/core";
import { collectPayloadEntries } from "./payload.ts";
import { parseDocxBundle } from "./parsers/docx.ts";
import { parseHtmlBundle } from "./parsers/html.ts";
import { parseNotionBundle } from "./parsers/notion.ts";
import { parseObsidianBundle } from "./parsers/obsidian.ts";
import { parseReadwiseBundle } from "./parsers/readwise.ts";
import { isStandaloneBlobEntry } from "./standalone-object-zip.ts";
import type { ParsedImportBundle, ZipEntryFile } from "./types.ts";

/**
 * Single entry point of the parse stage: turns a preview/commit payload into one
 * `ParsedImportBundle` regardless of format. The commit stage never looks at raw payload bytes.
 */
export function parseImportBundle(
  input: ImportPreviewInput,
  preExtractedEntries?: readonly ZipEntryFile[],
): ParsedImportBundle {
  const entries = (preExtractedEntries ?? collectPayloadEntries(input)).filter(
    (entry) => !isStandaloneBlobEntry(entry.path),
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
