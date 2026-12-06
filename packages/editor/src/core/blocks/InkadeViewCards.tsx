"use client";

import type { PropertyFieldDefinition, Space, ViewQueryDocumentItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentKindIcon, SpaceIcon } from "@inkade/ui";
import React from "react";
import { renderDynamicCellValue } from "./view-block-viewmodel.tsx";

export interface InkadeViewCardsProps {
  readonly documents: readonly ViewQueryDocumentItem[];
  readonly spaceById: ReadonlyMap<string, Pick<Space, "id" | "name" | "color" | "icon">>;
  readonly cardFields: readonly PropertyFieldDefinition[];
  readonly onOpenDocItem: (doc: ViewQueryDocumentItem, event: React.MouseEvent) => void;
}

export function InkadeViewCards({
  documents,
  spaceById,
  cardFields,
  onOpenDocItem,
}: InkadeViewCardsProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2 lg:grid-cols-3">
      {documents.map((item) => {
        const space = spaceById.get(item.spaceId);
        return (
          <button
            className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border/80 bg-background/80 p-3 text-left transition-[border-color,background-color] duration-[var(--duration-quick)] hover:border-primary/40 hover:bg-muted/30"
            key={item.id}
            onClick={(e) => onOpenDocItem(item, e)}
            type="button"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <DocumentKindIcon kind={item.kind} size="xs" />
                <span className="truncate text-xs font-semibold text-foreground">
                  {item.title}
                </span>
              </div>
              {space && <SpaceIcon color={space.color} icon={space.icon} size="xs" />}
            </div>
            {item.excerpt && (
              <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                {item.excerpt}
              </p>
            )}
            {cardFields.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {cardFields.map((field) => {
                  const val = item.properties?.[field.key];
                  if (val === undefined || val === null || val === "") return null;
                  return (
                    <React.Fragment key={field.key}>
                      {renderDynamicCellValue(item, field.key, field, t)}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}
