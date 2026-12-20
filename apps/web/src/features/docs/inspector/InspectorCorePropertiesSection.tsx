import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentKindIcon } from "@inkade/ui";
import type React from "react";
import type { DocumentReadingStats } from "../../shell/daily-studio.ts";
import { getDocumentKindLabel } from "../../shell/document-kind-ui-registry.ts";
import { formatInspectorTimestamp } from "./helpers.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface InspectorDocumentInfoSectionProps {
  readonly doc: DocumentRecord;
  readonly readingStats: DocumentReadingStats;
}

export function InspectorDocumentInfoSection({
  doc,
  readingStats,
}: InspectorDocumentInfoSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section
      className="flex flex-col gap-1.5 border-t border-border/60 pt-3 text-xs"
      data-inspector-section="info"
    >
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("inspector.infoTitle")}
      </p>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.kindLabel")}</span>
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <DocumentKindIcon kind={doc.kind} size="xs" />
          <span>{getDocumentKindLabel(doc.kind, t)}</span>
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.infoUpdated")}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground">
          {formatInspectorTimestamp(doc.updatedAt)}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.infoCreated")}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground">
          {formatInspectorTimestamp(doc.createdAt)}
        </span>
      </div>
      {doc.kind !== DOCUMENT_KINDS.byKey.Outline && (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t("inspector.infoWords")}</span>
            <span className="font-mono text-[11px] tabular-nums text-foreground">
              {t("document.statusWordCharCount", {
                words: readingStats.wordCount,
                chars: readingStats.charCount,
              })}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t("inspector.infoReadingTime")}</span>
            <span className="tabular-nums text-foreground">
              {t("reader.readingTime", { minutes: readingStats.minutes })}
            </span>
          </div>
        </>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("inspector.infoVersion")}</span>
        <span
          className="font-mono text-[11px] tabular-nums text-foreground"
          title={t("document.statusRevisionsCount", { count: doc.version })}
        >
          {t("common.version", { version: doc.version })}
        </span>
      </div>
    </section>
  );
}
