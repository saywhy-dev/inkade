"use client";

import type { ViewQueryDocumentItem } from "@inkade/core";
import { Badge, DocumentKindIcon, PropertyOptionPill, TagPill } from "@inkade/ui";
import type React from "react";
import type { BoardGroupBucket } from "./view-block-viewmodel.tsx";

type PillColor = NonNullable<React.ComponentProps<typeof PropertyOptionPill>["color"]>;

function toPillColor(raw: string | undefined): PillColor | undefined {
  switch (raw) {
    case "amber":
    case "blue":
    case "emerald":
    case "violet":
    case "rose":
    case "slate":
    case "indigo":
    case "teal":
    case "orange":
    case "pink":
      return raw;
    default:
      return undefined;
  }
}

export interface InkadeViewBoardProps {
  readonly groups: readonly BoardGroupBucket[];
  readonly onOpenDocItem: (doc: ViewQueryDocumentItem, event: React.MouseEvent) => void;
}

export function InkadeViewBoard({
  groups,
  onOpenDocItem,
}: InkadeViewBoardProps): React.ReactElement {
  return (
    <div className="flex gap-3 overflow-x-auto p-3">
      {groups.map((group) => (
        <div
          className="flex w-64 shrink-0 flex-col gap-2 rounded-lg border border-border/80 bg-muted/30 p-2"
          key={group.key}
        >
          <div className="flex items-center justify-between gap-2 px-1">
            {group.color ? (
              <PropertyOptionPill color={toPillColor(group.color)} label={group.label} />
            ) : (
              <span className="truncate text-xs font-semibold text-foreground">{group.label}</span>
            )}
            <Badge size="sm" variant="secondary">
              {group.docs.length}
            </Badge>
          </div>
          <div className="flex flex-col gap-1.5">
            {group.docs.map((item) => (
              <button
                className="flex cursor-pointer flex-col items-start gap-1 rounded-md border border-border/70 bg-background p-2 text-left transition-colors hover:border-primary/40"
                key={item.id}
                onClick={(e) => onOpenDocItem(item, e)}
                type="button"
              >
                <div className="flex w-full items-center gap-1.5">
                  <DocumentKindIcon kind={item.kind} size="xs" />
                  <span className="truncate text-xs font-medium text-foreground">
                    {item.title}
                  </span>
                </div>
                {item.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {item.tags.slice(0, 2).map((tag) => (
                      <TagPill key={tag} size="sm" tag={tag} />
                    ))}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
