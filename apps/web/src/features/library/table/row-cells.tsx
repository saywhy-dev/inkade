import {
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
  cn,
  DocumentKindIcon,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SpaceColorBadge,
  SpaceIcon,
} from "@inkade/ui";
import { CheckIcon, Columns2Icon, PinIcon, PinOffIcon } from "@inkade/ui/icons";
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
    <div className="flex min-w-0 items-center gap-2">
      <DocumentKindIcon kind={doc.kind} size="xs" />
      <span className="truncate font-medium text-foreground">{doc.title}</span>
      {doc.unreadAgentUpdate && (
        <>
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-primary"
            title={t("library.unreadAgentUpdate")}
          />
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
          {activeSpaces.map((s) => (
            <MenuItem key={s.id} onClick={() => onMoveSpace(doc.id, s.id)}>
              <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
              <span>{s.name}</span>
            </MenuItem>
          ))}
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
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-default disabled:opacity-60",
                docPriority !== "none"
                  ? priorityStyle.pillClass
                  : "border-transparent text-muted-foreground hover:border-border hover:bg-muted",
              )}
              data-testid={`library-inline-priority-${doc.id}`}
              disabled={isReadOnly || isPending}
              type="button"
            />
          }
        >
          {docPriority !== "none" && (
            <span className={cn("size-1.5 rounded-full", priorityStyle.dotClass)} />
          )}
          <span>{formatDocumentPriorityLabel(doc, null, t)}</span>
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-40" viewportClassName="p-1.5">
          <div className="flex flex-col gap-0.5">
            {TASK_PRIORITIES.map((p) => {
              const active = docPriority === p;
              const pStyle = getTaskPriorityStyle(p);
              return (
                <button
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent",
                    active && "bg-accent font-medium",
                  )}
                  key={p}
                  onClick={() => onSelectPriority(p)}
                  type="button"
                >
                  <span className="flex items-center gap-1.5">
                    {p !== "none" && (
                      <span className={cn("size-2 rounded-full", pStyle.dotClass)} />
                    )}
                    <span>
                      {p === "none" ? t("library.priorityNone") : t(getTaskPriorityLabelKey(p, true))}
                    </span>
                  </span>
                  {active && <CheckIcon className="size-3.5 text-primary" />}
                </button>
              );
            })}
          </div>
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
  onOpen,
}: {
  readonly doc: DocumentSummary;
  readonly isLgUp: boolean;
  readonly isReadOnly?: boolean | undefined;
  readonly onTogglePin: (doc: DocumentSummary) => void;
  readonly onSplit: (doc: DocumentSummary) => void;
  readonly onOpen: (doc: DocumentSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
      {!isReadOnly && (
        <Button
          aria-label={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
          className="group/pin opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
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
          className="opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={() => onSplit(doc)}
          size="icon-xs"
          title={t("library.openInSplitPane")}
          variant="ghost"
        >
          <Columns2Icon />
        </Button>
      )}
      <Button onClick={() => onOpen(doc)} size="xs" variant="ghost">
        {t("library.openAction")}
      </Button>
    </div>
  );
}
