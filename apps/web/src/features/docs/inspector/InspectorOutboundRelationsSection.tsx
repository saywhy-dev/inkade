import type { DocumentId, DocumentSummary, OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentKindIcon } from "@inkade/ui";
import { ArrowUpRightIcon } from "@inkade/ui/icons";
import type React from "react";

export interface OutboundRelationItem {
  readonly key: string;
  readonly targetId: DocumentId;
  readonly title: string;
  readonly kind: DocumentSummary["kind"];
  readonly label?: string | undefined;
}

export interface InspectorOutboundRelationsSectionProps {
  readonly outboundRelations: readonly OutboundRelationItem[];
  readonly onNavigateDoc: (targetDocumentId: DocumentId, sourceNodeId?: OutlineNodeId | null) => void;
}

export function InspectorOutboundRelationsSection({
  outboundRelations,
  onNavigateDoc,
}: InspectorOutboundRelationsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("inspector.outboundRelations")}
        </span>
        {outboundRelations.length > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {outboundRelations.length}
          </span>
        )}
      </div>
      {outboundRelations.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("inspector.noOutboundRelations")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {outboundRelations.map((item) => (
            <button
              className="group relative flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
              key={item.key}
              onClick={() => onNavigateDoc(item.targetId, null)}
              type="button"
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <DocumentKindIcon kind={item.kind} size="xs" />
                <span className="truncate font-medium text-foreground">
                  {item.title.trim() || t("common.untitled")}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {item.label && (
                  <span className="truncate text-[11px] text-muted-foreground">
                    {item.label}
                  </span>
                )}
                <ArrowUpRightIcon className="pointer-events-none absolute top-1/2 right-2 size-3 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
