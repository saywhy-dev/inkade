import type { DocumentId, DocumentSummary, PropertyFieldDefinition } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  DocumentKindIcon,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SelectPopoverList,
} from "@inkade/ui";
import { Link2Icon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";

export interface SchemaRelationDocControlProps {
  readonly field: PropertyFieldDefinition;
  readonly value: unknown;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onChangeValue: (next: unknown) => void;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
}

export function SchemaRelationDocControl({
  value,
  workspaceDocs,
  onChangeValue,
  onOpenDocument,
}: SchemaRelationDocControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [relationQuery, setRelationQuery] = useState("");
  const [relationOpen, setRelationOpen] = useState(false);

  const relatedId = typeof value === "string" ? value : null;
  const relatedDoc = relatedId ? workspaceDocs.find((d) => d.id === relatedId) : null;
  const needle = relationQuery.trim().toLowerCase();
  const candidates = workspaceDocs
    .filter((d) => d.trashedAt === null && (!needle || d.title.toLowerCase().includes(needle)))
    .slice(0, 8);

  return (
    <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
      {relatedDoc && onOpenDocument && (
        <button
          className="inline-flex max-w-36 cursor-pointer items-center gap-1 truncate rounded bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
          onClick={() => onOpenDocument(relatedDoc.id)}
          type="button"
        >
          <DocumentKindIcon kind={relatedDoc.kind} size="xs" />
          <span className="truncate">{relatedDoc.title}</span>
        </button>
      )}
      <Popover onOpenChange={setRelationOpen} open={relationOpen}>
        <PopoverTrigger
          render={
            <Button size="xs" type="button" variant="ghost">
              <Link2Icon className="size-3" />
              <span>{relatedDoc ? t("common.edit") : t("schema.types.relation_doc")}</span>
            </Button>
          }
        />
        <PopoverPopup align="end" className="w-64" viewportClassName="p-2">
          <div className="flex flex-col gap-1.5">
            <Input
              onChange={(e) => setRelationQuery(e.target.value)}
              placeholder={t("schema.relationSearchPlaceholder")}
              size="sm"
              value={relationQuery}
            />
            <SelectPopoverList
              footer={
                relatedId ? (
                  <Button
                    className="mt-1 w-full justify-start"
                    onClick={() => {
                      onChangeValue(undefined);
                      setRelationOpen(false);
                    }}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    {t("schema.relationClear")}
                  </Button>
                ) : undefined
              }
              maxHeightClassName="max-h-44"
              onSelect={(opt) => {
                onChangeValue(opt.value);
                setRelationOpen(false);
              }}
              options={candidates.map((cand) => ({
                value: cand.id,
                label: cand.title,
                leading: <DocumentKindIcon kind={cand.kind} size="xs" />,
              }))}
              selectedValue={relatedId}
              showCheckIcon={false}
            />
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
