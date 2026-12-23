import type { DocumentRecord, ReaderTypographyPrefs, EffectiveTheme } from "@inkade/core";
import {
  buildStandaloneDocumentHtml,
  triggerDocxFileDownload,
  triggerHtmlFileDownload,
} from "@inkade/editor/core";
import { getInkadeLocale, type useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { saveBlob } from "@inkade/ui";
import { formatTimestamp } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export async function exportDocumentAsMarkdown(
  client: InkadeClient,
  doc: DocumentRecord | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Promise<void> {
  if (!doc) return;
  try {
    const markdown = await client.documents.exportMarkdown(doc.id);
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    saveBlob(blob, `${doc.slug || doc.id}.md`);
  } catch (err) {
    inkadeNotifier.error(t("document.exportMdFailed"), err);
  }
}

export async function exportDocumentAsHtml(options: {
  readonly client: InkadeClient;
  readonly doc: DocumentRecord | null;
  readonly container: HTMLDivElement | null;
  readonly effectiveTheme: EffectiveTheme;
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<void> {
  const { client, doc, container, effectiveTheme, typographyPrefs, t } = options;
  if (!doc) return;
  try {
    let bodyHtml: string | undefined;
    const proseEl = container?.querySelector<HTMLElement>(".inkade-prose");
    if (proseEl) {
      const cloned = proseEl.cloneNode(true) as HTMLElement;
      for (const artifactNode of cloned.querySelectorAll("[data-inkade-artifact-block]")) {
        const fallbackEl = artifactNode.querySelector<HTMLElement>(
          "[data-inkade-artifact-static-fallback]",
        );
        if (fallbackEl) {
          fallbackEl.classList.remove("hidden");
          fallbackEl.removeAttribute("aria-hidden");
          artifactNode.replaceChildren(fallbackEl);
        } else {
          artifactNode.remove();
        }
      }
      for (const uiNode of cloned.querySelectorAll(
        "[data-inkade-ui-overlay], [data-inkade-dom-search], [data-testid='editor-static-toolbar']",
      )) {
        if (uiNode.hasAttribute("data-inkade-dom-search")) {
          uiNode.replaceWith(document.createTextNode(uiNode.textContent ?? ""));
        } else {
          uiNode.remove();
        }
      }
      bodyHtml = cloned.innerHTML;
    }
    const markdown = bodyHtml ? undefined : await client.documents.exportMarkdown(doc.id);
    const html = buildStandaloneDocumentHtml({
      title: doc.title,
      bodyHtml,
      markdown,
      theme: effectiveTheme,
      paperMode: typographyPrefs.paper,
      font: typographyPrefs.fontFamily,
      fontSize: typographyPrefs.fontSize,
      measure: typographyPrefs.measure,
      tags: doc.tags,
      updatedAt: formatTimestamp(doc.updatedAt, { variant: "iso-full" }),
      locale: getInkadeLocale(),
      untitledLabel: t("common.untitled"),
    });
    triggerHtmlFileDownload(`${doc.slug || doc.id}.html`, html);
  } catch (err) {
    inkadeNotifier.error(t("editor.exportHtmlFailed"), err);
  }
}

export async function exportDocumentAsDocx(
  client: InkadeClient,
  doc: DocumentRecord | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): Promise<void> {
  if (!doc) return;
  try {
    const bytes = await client.documents.exportDocx(doc.id);
    triggerDocxFileDownload(`${doc.slug || doc.id}.docx`, bytes);
  } catch (err) {
    inkadeNotifier.error(t("document.exportDocxFailed"), err);
  }
}

export function printDocumentAsPdf(): void {
  if (typeof window !== "undefined") {
    window.print();
  }
}
