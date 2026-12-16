import {
  asSpaceId,
  type DocumentSummary,
  type Space,
  type SpaceId,
  TASK_PRIORITIES,
  type TaskPriority,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  DocumentKindIcon,
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SelectPopoverList,
  SpaceColorBadge,
  SpaceIcon,
  StatusDot,
} from "@inkade/ui";
import { Columns2Icon, PinIcon, PinOffIcon, SidebarRightIcon } from "@inkade/ui/icons";
import type React from "react";
import {
  formatDocumentPriorityLabel,
  extractDocPriority,
} from "../document-presenters.ts";
import { getTaskPriorityLabelKey, getTaskPriorityStyle } from "../../shared/task-presenters.ts";
import { ClipFavicon } from "../../shared/clip-media.tsx";
import { extractDisplayProperties } from "../../shell/typed-properties.ts";

export function TitleCell({ doc }: { readonly doc: DocumentSummary }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex min-w-0 w-full items-center gap-2 overflow-hidden">
      <DocumentKindIcon className="shrink-0" kind={doc.kind} size="xs" />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{doc.title}</span>
      {doc.unreadAgentUpdate && (
        <>
          <StatusDot size="xs" title={t("library.unreadAgentUpdate")} tone="primary" />
          <span className="sr-only">{t("library.unreadAgentUpdate")}</span>
        </>
      )}
      {doc.pinned && (
        <PinIcon
          aria-label={t("library.pinnedFilterBadge")}
          className="size-3 shrink-0 text-amber-500 dark:text-warning"
        />
      )}
    </div>
  );
}

export function SpaceMenuCell({
  doc,
  space,
  activeSpaces,
  isReadOnly = false,
  onMoveSpace,
}: {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly activeSpaces: readonly Space[];
  readonly isReadOnly?: boolean | undefined;
  readonly onMoveSpace: (docId: DocumentSummary["id"], spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isReadOnly) {
    return (
      <span className="inline-flex max-w-32 items-center gap-1.5 px-1.5 py-0.5 text-xs text-foreground/85">
        <SpaceColorBadge color={space?.color} size="sm" />
        {space?.name ? (
          <span className="truncate">{space.name}</span>
        ) : (
          <span aria-hidden="true" className="truncate">
            —
          </span>
        )}
      </span>
    );
  }
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Menu>
        <MenuTrigger
          render={
            <button
              aria-label={
                space?.name
                  ? `${space.name} — ${t("library.quickMoveSpaceAria")}`
                  : t("library.quickMoveSpaceAria")
              }
              className="inline-flex max-w-32 cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-xs text-foreground/85 transition-colors hover:bg-muted"
              title={t("library.quickMoveSpaceAria")}
              type="button"
            />
          }
        >
          <SpaceColorBadge color={space?.color} size="sm" />
          {space?.name ? (
            <span className="truncate">{space.name}</span>
          ) : (
            <span aria-hidden="true" className="truncate">
              —
            </span>
          )}
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup
            onValueChange={(nextSpaceId) => {
              if (typeof nextSpaceId === "string") onMoveSpace(doc.id, asSpaceId(nextSpaceId));
            }}
            value={doc.spaceId}
          >
            {activeSpaces.map((s) => (
              <MenuRadioItem closeOnClick key={s.id} value={s.id}>
                <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
                <span>{s.name}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function PriorityCellEditor({
  doc,
  open,
  isReadOnly,
  isPending,
  onOpenChange,
  onSelectPriority,
}: {
  readonly doc: DocumentSummary;
  readonly open: boolean;
  readonly isReadOnly: boolean;
  readonly isPending: boolean;
  readonly onOpenChange: (nextOpen: boolean) => void;
  readonly onSelectPriority: (priority: TaskPriority) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const docPriority = extractDocPriority(doc);
  const priorityStyle = getTaskPriorityStyle(docPriority);

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Popover onOpenChange={onOpenChange} open={open}>
        <PopoverTrigger
          render={
            <button
              aria-label={t("library.quickEditPriorityAria")}
              className="inline-flex cursor-pointer items-center disabled:cursor-default disabled:opacity-60"
              data-testid={`library-inline-priority-${doc.id}`}
              disabled={isReadOnly || isPending}
              type="button"
            />
          }
        >
          <Badge
            className={
              docPriority !== "none"
                ? priorityStyle.pillClass
                : "border-transparent text-muted-foreground hover:border-border hover:bg-muted"
            }
            size="sm"
            variant={docPriority !== "none" ? "outline" : "secondary"}
          >
            {docPriority !== "none" && <StatusDot className={priorityStyle.dotClass} size="xs" />}
            <span>{formatDocumentPriorityLabel(doc, null, t)}</span>
          </Badge>
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-40" viewportClassName="p-1.5">
          <SelectPopoverList
            onSelect={(opt) => {
              onOpenChange(false);
              onSelectPriority(opt.value);
            }}
            options={TASK_PRIORITIES.map((p) => ({
              value: p,
              label:
                p === "none" ? t("library.priorityNone") : t(getTaskPriorityLabelKey(p, true)),
              leading:
                p !== "none" ? (
                  <StatusDot className={getTaskPriorityStyle(p).dotClass} size="sm" />
                ) : undefined,
            }))}
            scrollable={false}
            selectedValue={docPriority}
          />
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export function PropertiesBadgeCell({ doc }: { readonly doc: DocumentSummary }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const propsInfo = extractDisplayProperties(doc);
  const visibleProps = propsInfo.allEntries.slice(0, 2);
  if (visibleProps.length === 0 && !propsInfo.sourceDomain) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      {propsInfo.sourceDomain && (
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
      {visibleProps
        .filter((p) => !(p.key === "sourceUrl" && propsInfo.sourceDomain))
        .map((prop) => (
          <Badge key={prop.key} size="sm" variant="outline">
            <span className="text-muted-foreground">
              {prop.labelKey ? t(prop.labelKey) : prop.key}
            </span>
            <span className="max-w-24 truncate">{prop.displayValue}</span>
          </Badge>
        ))}
    </div>
  );
}

export function RowActionsCell({
  doc,
  isLgUp,
  isReadOnly = false,
  onTogglePin,
  onSplit,
  onSidePeek,
  onOpen,
}: {
  readonly doc: DocumentSummary;
  readonly isLgUp: boolean;
  readonly isReadOnly?: boolean | undefined;
  readonly onTogglePin: (doc: DocumentSummary) => void;
  readonly onSplit: (doc: DocumentSummary) => void;
  readonly onSidePeek: (doc: DocumentSummary) => void;
  readonly onOpen: (doc: DocumentSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="group/actions relative flex w-full items-center justify-end"
      onClick={(e) => e.stopPropagation()}
    >
      <Button
        className="shrink-0 transition-opacity group-hover/row:pointer-events-none group-hover/row:opacity-0 group-focus-within/actions:pointer-events-none group-focus-within/actions:opacity-0 [@media(hover:none)]:pointer-events-none [@media(hover:none)]:opacity-0"
        onClick={() => onOpen(doc)}
        size="xs"
        variant="ghost"
      >
        {t("library.openAction")}
      </Button>
      <div className="pointer-events-none absolute top-1/2 right-0 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-md border border-border/60 bg-popover/95 px-0.5 py-0.5 opacity-0 shadow-xs backdrop-blur-xs transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/actions:pointer-events-auto group-focus-within/actions:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
        {!isReadOnly && (
          <Button
            aria-label={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
            className="group/pin"
            onClick={() => onTogglePin(doc)}
            size="icon-xs"
            title={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
            variant="ghost"
          >
            {doc.pinned ? (
              <>
                <PinIcon className="text-amber-500 dark:text-warning group-hover/pin:hidden" />
                <PinOffIcon className="hidden text-amber-500 dark:text-warning group-hover/pin:block" />
              </>
            ) : (
              <PinIcon className="text-muted-foreground" />
            )}
          </Button>
        )}
        {isLgUp && (
          <Button
            aria-label={t("library.openInSplitPane")}
            onClick={() => onSplit(doc)}
            size="icon-xs"
            title={t("library.openInSplitPane")}
            variant="ghost"
          >
            <Columns2Icon />
          </Button>
        )}
        <Button
          aria-label={t("document.openInSidePeek")}
          data-testid={`library-table-row-peek-${doc.id}`}
          onClick={() => onSidePeek(doc)}
          size="icon-xs"
          title={t("document.openInSidePeek")}
          variant="ghost"
        >
          <SidebarRightIcon />
        </Button>
      </div>
    </div>
  );
}
