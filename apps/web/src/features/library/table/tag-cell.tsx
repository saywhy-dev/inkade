import { stripTagPrefix, type DocumentId, type DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input, Popover, PopoverPopup, PopoverTrigger, TagList, TagPill } from "@inkade/ui";
import { CloseIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

export interface LibraryTagChange {
  readonly addTags?: readonly string[] | undefined;
  readonly removeTags?: readonly string[] | undefined;
}

export interface InlineTagEditorCellProps {
  readonly doc: DocumentSummary;
  readonly allWorkspaceTags: readonly string[];
  readonly isReadOnly: boolean;
  readonly isPending: boolean;
  readonly onChangeTags: (docId: DocumentId, change: LibraryTagChange) => void;
}

/** Isolates tag popover open/draft state per cell so typing never triggers table-level column rebuilds. */
export function InlineTagEditorCell({
  doc,
  allWorkspaceTags,
  isReadOnly,
  isPending,
  onChangeTags,
}: InlineTagEditorCellProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const tagSuggestions = useMemo(
    () => allWorkspaceTags.filter((tag) => !doc.tags.includes(tag)),
    [allWorkspaceTags, doc.tags],
  );

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Popover
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setDraft("");
        }}
        open={open}
      >
        <PopoverTrigger
          render={
            <button
              aria-label={t("library.quickEditTagsAria")}
              className="group/tagbtn relative flex w-full min-w-0 cursor-pointer items-center rounded px-1 py-0.5 text-left transition-colors hover:bg-muted disabled:cursor-default"
              data-testid={`library-inline-tags-${doc.id}`}
              disabled={isReadOnly}
              type="button"
            />
          }
        >
          <div className="min-w-0 flex-1">
            <TagList
              emptyFallback={<span className="text-muted-foreground">—</span>}
              formatOverflow={(count) => t("library.moreTagsCount", { count })}
              maxFallbackVisible={2}
              size="sm"
              tags={doc.tags}
            />
          </div>
          {!isReadOnly && (
            <span className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center rounded-sm bg-gradient-to-l from-muted via-muted/95 to-transparent pl-3 opacity-0 transition-opacity group-hover/tagbtn:opacity-100 group-focus-visible/tagbtn:opacity-100 [@media(hover:none)]:opacity-100">
              <PlusIcon className="size-3 text-muted-foreground" />
            </span>
          )}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-64 p-2.5" density="flush">
          <div className="flex flex-col gap-2.5">
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const cleanTag = stripTagPrefix(draft);
                if (!cleanTag) return;
                if (!doc.tags.includes(cleanTag)) {
                  onChangeTags(doc.id, { addTags: [cleanTag] });
                }
                setDraft("");
              }}
            >
              <Input
                className="min-w-0 flex-1 text-xs"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
                }}
                placeholder={t("library.addTagPlaceholder")}
                size="sm"
                type="text"
                value={draft}
              />
              <Button disabled={!draft.trim() || isPending} size="xs" type="submit">
                {t("library.addTagAction")}
              </Button>
            </form>
            {doc.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 border-t border-border/60 pt-2">
                {doc.tags.map((tag) => (
                  <span
                    className="inline-flex items-center gap-0.5 rounded-full bg-accent/55 pr-0.5"
                    key={tag}
                  >
                    <TagPill
                      onClick={() => onChangeTags(doc.id, { removeTags: [tag] })}
                      size="sm"
                      tag={tag}
                    />
                    <Button
                      aria-label={t("document.removeTagAria", { tag })}
                      onClick={() => onChangeTags(doc.id, { removeTags: [tag] })}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <CloseIcon />
                    </Button>
                  </span>
                ))}
              </div>
            )}
            {tagSuggestions.length === 0 ? (
              doc.tags.length === 0 && (
                <p className="text-[11px] text-muted-foreground">{t("library.noWorkspaceTags")}</p>
              )
            ) : (
              <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto border-t border-border/60 pt-2">
                {tagSuggestions.map((tag) => (
                  <TagPill
                    key={tag}
                    onClick={() => onChangeTags(doc.id, { addTags: [tag] })}
                    size="sm"
                    tag={tag}
                  />
                ))}
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
