import { stripTagPrefix, type DocumentId, type DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input, Popover, PopoverPopup, PopoverTrigger, TagList } from "@inkade/ui";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { useMemo, useState } from "react";

export interface InlineTagEditorCellProps {
  readonly doc: DocumentSummary;
  readonly allWorkspaceTags: readonly string[];
  readonly isReadOnly: boolean;
  readonly isPending: boolean;
  readonly onUpdateTags: (docId: DocumentId, tags: readonly string[]) => void;
}

/** Isolates tag popover open/draft state per cell so typing never triggers table-level column rebuilds. */
export function InlineTagEditorCell({
  doc,
  allWorkspaceTags,
  isReadOnly,
  isPending,
  onUpdateTags,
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
              className="group/tagbtn flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted disabled:cursor-default"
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
            <AddIcon className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/tagbtn:opacity-100" />
          )}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-64" viewportClassName="p-2.5">
          <div className="flex flex-col gap-2.5">
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const cleanTag = stripTagPrefix(draft);
                if (!cleanTag) return;
                if (!doc.tags.includes(cleanTag)) {
                  onUpdateTags(doc.id, [...doc.tags, cleanTag]);
                }
                setDraft("");
              }}
            >
              <Input
                className="min-w-0 flex-1 text-xs"
                onChange={(e) => setDraft(e.target.value)}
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
                  <button
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                    key={tag}
                    onClick={() =>
                      onUpdateTags(
                        doc.id,
                        doc.tags.filter((item) => item !== tag),
                      )
                    }
                    type="button"
                  >
                    <span>{tag}</span>
                    <CloseIcon className="size-2.5" />
                  </button>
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
                  <button
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground"
                    key={tag}
                    onClick={() => onUpdateTags(doc.id, [...doc.tags, tag])}
                    type="button"
                  >
                    <AddIcon className="size-2.5" />
                    <span>{tag}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
