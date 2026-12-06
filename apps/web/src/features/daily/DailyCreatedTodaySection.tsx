import { resolveDocumentDisplayTitle } from "@inkade/core";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  DocumentKindIcon,
  Skeleton,
  TagPill,
} from "@inkade/ui";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import type React from "react";
import { useMemo } from "react";
import { indexSpacesById } from "./selectors.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyCreatedTodaySection({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const { t, navigation, allDocsQuery, spaces, createdTodayDocs } = state;
  const spacesById = useMemo(() => indexSpacesById(spaces), [spaces]);

  return (
    <Collapsible className="flex flex-col gap-2.5 py-3.5" defaultOpen>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <AltArrowDownIcon className="size-3.5 -rotate-90 transition-transform duration-[var(--duration-micro)] group-data-[panel-open]:rotate-0" />
          <span>{t("daily.createdTodayTitle")}</span>
        </span>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {createdTodayDocs.length}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {allDocsQuery.isPending ? (
          <div className="flex flex-col gap-1.5">
            {["w-36", "w-28"].map((wClass, idx) => (
              <div className="flex flex-col gap-1 rounded-lg px-2 py-1.5" key={idx}>
                <Skeleton className={`h-3.5 ${wClass}`} />
                <Skeleton className="h-3 w-20" />
              </div>
            ))}
          </div>
        ) : allDocsQuery.isError ? (
          <div className="flex flex-col items-start gap-1.5">
            <p className="text-xs text-destructive-text">{t("daily.createdTodayLoadFailed")}</p>
            <Button onClick={() => void allDocsQuery.refetch()} size="xs" variant="outline">
              {t("common.retry")}
            </Button>
          </div>
        ) : createdTodayDocs.length === 0 ? (
          <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground/80">
            <FileTextIcon className="size-3.5 shrink-0 opacity-70" />
            <span>{t("daily.createdTodayEmpty")}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {createdTodayDocs.map((item) => {
              const space = spacesById.get(item.spaceId);
              return (
                <div
                  className="flex items-start justify-between gap-1.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/70"
                  key={item.id}
                >
                  <button
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left"
                    onClick={() => navigation.openDocument(item.id)}
                    type="button"
                  >
                    <div className="flex items-center gap-2">
                      <DocumentKindIcon kind={item.kind} size="xs" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                        {resolveDocumentDisplayTitle(item, t("common.untitled"))}
                      </span>
                    </div>
                    {(space || item.tags.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1 pl-5">
                        {space && (
                          <span className="text-[10px] text-muted-foreground">{space.name}</span>
                        )}
                        {item.tags.slice(0, 2).map((tag) => (
                          <TagPill key={tag} size="sm" tag={tag} />
                        ))}
                      </div>
                    )}
                  </button>
                  <CopyButton
                    copiedLabel={t("common.copied")}
                    label={t("agentControl.dailyCopyWikilink")}
                    size="icon-xs"
                    value={`[[${item.title}]]`}
                  />
                </div>
              );
            })}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
