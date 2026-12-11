import { resolveDocumentDisplayTitle, type DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge } from "@inkade/ui";
import { CloseIcon, DocumentTextIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";

export function AskComposerContextChips({
  isMultiSourceScope,
  isStreaming,
  attachedRouteDoc,
  onSelectTemplate,
  onRemoveActiveDoc,
}: {
  readonly isMultiSourceScope: boolean;
  readonly isStreaming: boolean;
  readonly attachedRouteDoc: DocumentSummary | null;
  readonly onSelectTemplate: (key: string, prompt: string) => void;
  readonly onRemoveActiveDoc: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const synthesisTemplates = useMemo(
    () => [
      { key: "matrix", label: t("ask.templateMatrixLabel"), prompt: t("ask.templateMatrixPrompt") },
      { key: "consensus", label: t("ask.templateConsensusLabel"), prompt: t("ask.templateConsensusPrompt") },
      { key: "deep", label: t("ask.templateDeepSummaryLabel"), prompt: t("ask.templateDeepSummaryPrompt") },
      { key: "actions", label: t("ask.templateActionsLabel"), prompt: t("ask.templateActionsPrompt") },
    ],
    [t],
  );

  return (
    <>
      {isMultiSourceScope && !isStreaming ? (
        <div className="flex flex-wrap items-center gap-1 px-0.5" data-testid="ask-synthesis-templates">
          {synthesisTemplates.map((tpl) => (
            <button
              className="cursor-pointer rounded-full border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground"
              key={tpl.key}
              onClick={() => onSelectTemplate(tpl.key, tpl.prompt)}
              type="button"
            >
              {tpl.label}
            </button>
          ))}
        </div>
      ) : null}
      {attachedRouteDoc ? (
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          <Badge className="gap-1" size="sm" variant="info">
            <DocumentTextIcon className="size-3" />
            <span className="max-w-52 truncate">
              {t("ask.activeDocContextChip", {
                title: resolveDocumentDisplayTitle(attachedRouteDoc, t("common.untitled")),
              })}
            </span>
            <button
              aria-label={t("ask.removeActiveDocAria")}
              className="inline-flex cursor-pointer items-center text-current/80 hover:text-current"
              onClick={onRemoveActiveDoc}
              type="button"
            >
              <CloseIcon className="size-2.5" />
            </button>
          </Badge>
        </div>
      ) : null}
    </>
  );
}
