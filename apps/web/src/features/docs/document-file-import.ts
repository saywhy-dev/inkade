import { resolveDocumentDisplayTitle, type DocumentRecord, type SpaceId, DOCUMENT_KINDS } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface ImportedDocumentPayload {
  readonly document: DocumentRecord;
  readonly liveMarkdown: string;
}

type FileImportStrategy = (options: {
  readonly client: InkadeClient;
  readonly file: File;
  readonly spaceId: SpaceId;
}) => Promise<ImportedDocumentPayload>;

const importPdfStrategy: FileImportStrategy = async ({ client, file, spaceId }) => {
  const res = await client.pdf.upload({ file, filename: file.name, spaceId });
  return { document: res.document, liveMarkdown: res.document.contentMarkdown };
};

const importDocxStrategy: FileImportStrategy = async ({ client, file, spaceId }) => {
  const res = await client.documents.importDocx({ file, filename: file.name, spaceId });
  return { document: res.document, liveMarkdown: res.document.contentMarkdown };
};

const importMarkdownStrategy: FileImportStrategy = async ({ client, file, spaceId }) => {
  const rawText = await file.text();
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const firstHeadingMatch = lines[0]?.match(/^#\s+(.+)$/);
  const extractedTitle = firstHeadingMatch?.[1]?.trim() ?? file.name.replace(/\.(md|markdown)$/i, "");
  const body = firstHeadingMatch ? lines.slice(1).join("\n").replace(/^\n+/, "") : rawText;
  const created = await client.documents.create({
    spaceId,
    kind: DOCUMENT_KINDS.byKey.Article,
    title: extractedTitle,
    contentMarkdown: extractedTitle ? `# ${extractedTitle}\n\n${body}` : body,
  });
  return { document: created, liveMarkdown: body };
};

const FILE_IMPORT_STRATEGIES: ReadonlyArray<{
  readonly matches: (file: File, lowerName: string) => boolean;
  readonly run: FileImportStrategy;
}> = [
  {
    matches: (file, lower) => lower.endsWith(".pdf") || file.type === "application/pdf",
    run: importPdfStrategy,
  },
  {
    matches: (_file, lower) => lower.endsWith(".docx"),
    run: importDocxStrategy,
  },
  {
    matches: (_file, lower) => lower.endsWith(".md") || lower.endsWith(".markdown"),
    run: importMarkdownStrategy,
  },
];

export async function importDocumentFileByType(options: {
  readonly client: InkadeClient;
  readonly file: File;
  readonly spaceId: SpaceId;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<ImportedDocumentPayload | null> {
  const lower = options.file.name.toLowerCase();
  const matched = FILE_IMPORT_STRATEGIES.find((entry) => entry.matches(options.file, lower));
  if (!matched) {
    inkadeNotifier.error(options.t("document.starterImportUnsupported"));
    return null;
  }
  const imported = await matched.run(options);
  inkadeNotifier.success(
    options.t("document.starterImportSuccess", {
      title: resolveDocumentDisplayTitle(imported.document, options.file.name),
    }),
  );
  return imported;
}
