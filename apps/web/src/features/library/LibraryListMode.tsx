import { formatRelativeTime, type DocumentId } from "@inkade/core";
import { useInkadeLocale } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DocumentKindIcon,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
  SpaceColorBadge,
  SpaceIcon,
  TagList,
} from "@inkade/ui";
import { ClipFavicon } from "../shared/clip-media.tsx";
import { Columns2Icon } from "@solar-icons/react/linear/columns-2";
import { PinIcon } from "@solar-icons/react/linear/pin";
import { PinOffIcon } from "@solar-icons/react/linear/pin-off";
import type React from "react";
import { useEffect, useRef } from "react";
import { MasterListBody, MasterListRow } from "../shell/MasterListPane.tsx";
import { extractDisplayProperties, getDocumentExcerpt } from "../shell/typed-properties.ts";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { LibraryListSkeleton } from "../shell/ViewSkeletons.tsx";
import {
  DocAdeBadge,
  LibraryEmptyState,
  LibraryPaginationFooter,
} from "./LibrarySharedControls.tsx";
import { summarizeDocAde } from "./types.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

export interface LibraryListModeProps {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}

export function LibraryListMode({
  state,
  scrollToDocIdRef,
}: LibraryListModeProps): React.ReactElement {
  const { locale } = useInkadeLocale();
  const {
    t,
    navigation,
    isLgUp,
    isCompact,
    displayOptions,
    docsQuery,
    filteredDocs,
    activeSpace,
    activeSpaces,
    spaceById,
    bindingsByDocId,
    selectedDocId,
    setSelectedDocId,
    selectedDocIds,
    splitDocId,
    setSplitDocId,
    kindLabels,
    itemRefs,
    toggleDocSelection,
    togglePinMutation,
    quickMoveSpaceMutation,
    onSelectDocument,
  } = state;

  const viewportRef = useRef<HTMLDivElement>(null);

  const virtualizer = useListVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: filteredDocs.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => (isCompact ? 76 : 108),
    overscan: 8,
    gap: 6,
    getItemKey: (index) => filteredDocs[index]?.id ?? index,
  });

  useEffect(() => {
    scrollToDocIdRef.current = (docId: DocumentId) => {
      const idx = filteredDocs.findIndex((d) => d.id === docId);
      if (idx >= 0) {
        virtualizer.scrollToIndex(idx, { align: "auto" });
      } else {
        itemRefs.current.get(docId)?.scrollIntoView({ block: "nearest" });
      }
    };
    return () => {
      scrollToDocIdRef.current = null;
    };
  }, [filteredDocs, itemRefs, scrollToDocIdRef, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <ScrollArea className="min-h-0 flex-1" scrollFade viewportRef={viewportRef}>
      {docsQuery.isPending ? (
        <LibraryListSkeleton compact={isCompact} />
      ) : filteredDocs.length === 0 ? (
        <LibraryEmptyState
          onCreateArticle={() =>
            navigation.openNewDocument?.({
              spaceId: activeSpace?.id,
              kind: activeSpace?.defaultKind === "outline" ? "outline" : "article",
            })
          }
        />
      ) : (
        <MasterListBody
          className={cn(
            "pb-6 md:pb-2",
            selectedDocIds.size > 0 && "pb-20 md:pb-20",
          )}
        >
          <div
            className="relative w-full"
            data-testid="library-list-virtual"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualItems.map((virtualRow) => {
              const doc = filteredDocs[virtualRow.index];
              if (!doc) return null;
              const isSelected = selectedDocId === doc.id;
              const isBulkSelected = selectedDocIds.has(doc.id);
              const isSplitActive = splitDocId === doc.id;
              const space = spaceById.get(doc.spaceId);
              const propsInfo = extractDisplayProperties(doc);
              const excerpt = getDocumentExcerpt(doc, 120);
              const adeSummary = summarizeDocAde(bindingsByDocId.get(doc.id));
              const firstProp = propsInfo.presetEntries.find(
                (e) => !(e.key === "sourceUrl" && propsInfo.sourceDomain),
              );

              const handleSelectRow = (e: React.MouseEvent<HTMLElement>): void => {
                if (
                  (e.metaKey || e.ctrlKey) &&
                  selectedDocId &&
                  selectedDocId !== doc.id &&
                  isLgUp
                ) {
                  setSplitDocId(doc.id);
                  return;
                }
                setSelectedDocId(doc.id);
                onSelectDocument?.(doc);
              };

              const rowTone = isBulkSelected
                ? "bulk"
                : isSplitActive
                  ? "split"
                  : doc.unreadAgentUpdate
                    ? "unread"
                    : "default";

              return (
                <MasterListRow
                  as="div"
                  className="absolute top-0 left-0"
                  data-index={virtualRow.index}
                  density={isCompact ? "compact" : "comfortable"}
                  elementRef={(el) => {
                    virtualizer.measureElement(el);
                    if (el) itemRefs.current.set(doc.id, el);
                    else itemRefs.current.delete(doc.id);
                  }}
                  key={doc.id}
                  selected={isSelected && !isBulkSelected && !isSplitActive}
                  style={{
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  tone={rowTone}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      className="line-clamp-2 min-w-0 flex-1 cursor-pointer text-left text-sm font-semibold leading-snug text-foreground focus-visible:outline-none after:absolute after:inset-0 after:z-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-ring"
                      onClick={handleSelectRow}
                      type="button"
                    >
                      {doc.title}
                    </button>
                    <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
                      {doc.unreadAgentUpdate && (
                        <>
                          <span
                            aria-hidden="true"
                            className="size-2 rounded-full bg-primary animate-pulse"
                            title={t("library.unreadAgentUpdate")}
                          />
                          <span className="sr-only">{t("library.unreadAgentUpdate")}</span>
                        </>
                      )}
                      {doc.pinned && (
                        <PinIcon className="size-3 text-amber-500 dark:text-warning" />
                      )}
                      <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                        <DocumentKindIcon kind={doc.kind} size="xs" />
                      </span>
                    </div>
                  </div>

                  {displayOptions.showExcerpt && excerpt && (
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {excerpt}
                    </p>
                  )}

                  <div
                    className="relative z-10 mt-0.5 flex min-h-6 items-center justify-between gap-2 text-[11px] text-muted-foreground"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <Menu>
                        <MenuTrigger
                          render={
                            <button
                              aria-label={`${space?.name ?? kindLabels[doc.kind]} — ${t("library.quickMoveSpaceAria")}`}
                              className="inline-flex max-w-28 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-muted"
                              title={t("library.quickMoveSpaceAria")}
                              type="button"
                            />
                          }
                        >
                          <SpaceColorBadge color={space?.color} size="sm" />
                          <span className="truncate">
                            {space?.name ?? kindLabels[doc.kind]}
                          </span>
                        </MenuTrigger>
                        <MenuPopup align="start">
                          {activeSpaces.map((s) => (
                            <MenuItem
                              key={s.id}
                              onClick={() =>
                                quickMoveSpaceMutation.mutate({
                                  docId: doc.id,
                                  spaceId: s.id,
                                })
                              }
                            >
                              <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
                              <span>{s.name}</span>
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>

                      {displayOptions.showProperties && propsInfo.sourceDomain && (
                        <span
                          className="inline-flex min-w-0 max-w-36 items-center gap-1.5 text-[11px] text-muted-foreground"
                          title={propsInfo.sourceDomain}
                        >
                          <ClipFavicon
                            className="size-3.5"
                            domain={propsInfo.sourceDomain}
                            faviconUrl={propsInfo.faviconUrl}
                          />
                          <span className="truncate">{propsInfo.sourceDomain}</span>
                        </span>
                      )}
                      {displayOptions.showProperties && firstProp && (
                        <Badge size="sm" variant="outline">
                          <span className="max-w-20 truncate">{firstProp.displayValue}</span>
                        </Badge>
                      )}
                      {displayOptions.showAdeBadge && <DocAdeBadge summary={adeSummary} />}
                      {displayOptions.showTags && doc.tags.length > 0 && (
                        <TagList
                          className="min-w-20 flex-1"
                          formatOverflow={(count) => t("library.moreTagsCount", { count })}
                          maxFallbackVisible={2}
                          size="sm"
                          tags={doc.tags}
                        />
                      )}
                    </div>

                    <div className="relative flex shrink-0 items-center justify-end">
                      <span
                        className={cn(
                          "shrink-0 font-mono text-[11px] tabular-nums transition-opacity",
                          selectedDocIds.size > 0 || isBulkSelected
                            ? "opacity-0"
                            : "opacity-100 [@media(hover:hover)]:group-hover:opacity-0 group-focus-within:opacity-0",
                        )}
                      >
                        {formatRelativeTime(doc.updatedAt, { locale })}
                      </span>

                      <div
                        className={cn(
                          "absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-1 rounded-md bg-card/95 px-1 py-0.5 shadow-xs backdrop-blur-xs transition-opacity",
                          selectedDocIds.size > 0 || isBulkSelected
                            ? "pointer-events-auto opacity-100"
                            : "pointer-events-none opacity-0 [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
                        )}
                      >
                        <Checkbox
                          aria-label={t("library.selectItemAria", { title: doc.title })}
                          checked={isBulkSelected}
                          onCheckedChange={() => toggleDocSelection(doc.id)}
                        />
                        <div className="hidden items-center gap-0.5 [@media(hover:hover)]:flex">
                          <Button
                            aria-label={
                              doc.pinned ? t("library.unpinAction") : t("library.pinAction")
                            }
                            onClick={() =>
                              togglePinMutation.mutate({
                                docId: doc.id,
                                pinned: !doc.pinned,
                              })
                            }
                            size="icon-xs"
                            title={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
                            variant="ghost"
                          >
                            {doc.pinned ? <PinOffIcon className="text-amber-500" /> : <PinIcon />}
                          </Button>
                          {isLgUp && selectedDocId && selectedDocId !== doc.id && (
                            <Button
                              aria-label={t("library.openInSplitPane")}
                              aria-pressed={isSplitActive}
                              onClick={() => setSplitDocId(isSplitActive ? null : doc.id)}
                              size="icon-xs"
                              title={t("library.openInSplitPane")}
                              variant={isSplitActive ? "secondary" : "ghost"}
                            >
                              <Columns2Icon />
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </MasterListRow>
              );
            })}
          </div>

          <LibraryPaginationFooter
            hasNextPage={Boolean(docsQuery.hasNextPage)}
            isFetchingNextPage={docsQuery.isFetchingNextPage}
            isPending={docsQuery.isPending}
            onLoadMore={() => void docsQuery.fetchNextPage()}
            totalLoaded={filteredDocs.length}
          />
        </MasterListBody>
      )}
    </ScrollArea>
  );
}
