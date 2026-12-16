import type { DocumentSummary } from "@inkade/core";
import {
  buildStandaloneDocumentHtml,
  triggerDocxFileDownload,
  triggerHtmlFileDownload,
} from "@inkade/editor/core";
import type { useInkadeClient } from "@inkade/sdk/react";
import { saveBlob } from "@inkade/ui";
import { buildAbsoluteAppUrl } from "../../../lib/public-urls.ts";

export type LibraryDocClient = ReturnType<typeof useInkadeClient>;
export type LibraryDocFailureHandler = (failureKey: string) => (err: unknown) => void;

export interface LibraryDocClipboardHandlers {
  readonly onCopyLink: () => void;
  readonly onCopyTitle: () => void;
  readonly onCopyMarkdown: () => void;
  readonly onCopyPrompt: () => void;
}

export interface LibraryDocExportHandlers {
  readonly onExportMd: () => void;
  readonly onExportHtml: () => void;
  readonly onExportDocx: () => void;
  readonly onPrintPdf: () => void;
}

function resolveLibraryDocLink(doc: DocumentSummary): string {
  return buildAbsoluteAppUrl(`/docs/${encodeURIComponent(doc.id)}`);
}

function buildLibraryDocAiPrompt(doc: DocumentSummary, markdown: string): string {
  const body = markdown.trim();
  return [`# ${doc.title || "Untitled"}`, "", body].join("\n").trim();
}

function triggerMarkdownDownload(doc: DocumentSummary, markdown: string): void {
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  saveBlob(blob, `${doc.slug || doc.id}.md`);
}

function buildHtmlForDoc(doc: DocumentSummary, markdown: string): string {
  return buildStandaloneDocumentHtml({ title: doc.title, markdown, theme: "light" });
}

/**
 * Copy actions all funnel through one `copyText` so the clipboard contract (silent empty values,
 * success toast only when a label is given) stays identical across link, title, Markdown, prompt.
 */
export function buildLibraryDocClipboardHandlers(params: {
  readonly doc: DocumentSummary;
  readonly client: LibraryDocClient;
  readonly copyText: (value: string, title?: string) => void;
  readonly failWith: LibraryDocFailureHandler;
  readonly copyMarkdownLabel: string;
  readonly copyPromptLabel: string;
}): LibraryDocClipboardHandlers {
  const { client, copyMarkdownLabel, copyPromptLabel, copyText, doc, failWith } = params;
  const markdown = () => client.documents.exportMarkdown(doc.id);

  return {
    onCopyLink: () => copyText(resolveLibraryDocLink(doc)),
    onCopyTitle: () => copyText(doc.title),
    onCopyMarkdown: () => {
      markdown()
        .then((value) => copyText(value, copyMarkdownLabel))
        .catch(failWith("document.exportMdFailed"));
    },
    onCopyPrompt: () => {
      markdown()
        .then((value) => copyText(buildLibraryDocAiPrompt(doc, value), copyPromptLabel))
        .catch(failWith("document.exportMdFailed"));
    },
  };
}

export function buildLibraryDocExportHandlers(params: {
  readonly doc: DocumentSummary;
  readonly client: LibraryDocClient;
  readonly failWith: LibraryDocFailureHandler;
}): LibraryDocExportHandlers {
  const { client, doc, failWith } = params;
  const markdown = () => client.documents.exportMarkdown(doc.id);

  return {
    onExportMd: () => {
      markdown()
        .then((value) => triggerMarkdownDownload(doc, value))
        .catch(failWith("document.exportMdFailed"));
    },
    onExportHtml: () => {
      markdown()
        .then((value) =>
          triggerHtmlFileDownload(`${doc.slug || doc.id}.html`, buildHtmlForDoc(doc, value)),
        )
        .catch(failWith("editor.exportHtmlFailed"));
    },
    onExportDocx: () => {
      client.documents
        .exportDocx(doc.id)
        .then((bytes) => triggerDocxFileDownload(`${doc.slug || doc.id}.docx`, bytes))
        .catch(failWith("document.exportDocxFailed"));
    },
    onPrintPdf: () => {
      if (typeof window !== "undefined") window.print();
    },
  };
}
