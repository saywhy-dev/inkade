import { CORE_ENTITY_TYPES, isCustomEntityType, SEMANTIC_SEARCH_MODES } from "@inkade/core";
import { resolveDocumentDisplayTitle, type DocumentKind, type OpenEntityType } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, CommandItem, CommandShortcut, DocumentKindIcon, Kbd, Spinner } from "@inkade/ui";
import {
  ChatIcon,
  CheckIcon,
  CheckSquareIcon,
  FolderKanbanIcon,
  Link2Icon,
  ListTreeIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { getDocumentKindLabels } from "../../features/shell/document-kind-ui-registry.ts";
import {
  HighlightedSnippet,
  type CommandPaletteSearchHit,
  type InternalCommandPaletteEntry,
} from "./command-palette-types.tsx";

function renderSearchHitIcon(hit: CommandPaletteSearchHit): React.ReactElement {
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.Task) return <CheckSquareIcon className="size-4 text-muted-foreground" />;
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.Project) return <FolderKanbanIcon className="size-4 text-muted-foreground" />;
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.EntityComment) return <ChatIcon className="size-4 text-muted-foreground" />;
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) return <ListTreeIcon className="size-4 text-muted-foreground" />;
  return <DocumentKindIcon className="size-4 text-muted-foreground" kind={hit.kind ?? "article"} />;
}

/**
 * Human group headings for the entity-grouped result list. Real entity types map onto the plain
 * words a reader uses ("notes", "tasks", "highlights"), never internal schema names.
 */
export function resolveEntityGroupLabel(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): (entityType: OpenEntityType) => string {
  return (entityType) => {
    switch (entityType) {
      case CORE_ENTITY_TYPES.byKey.Document: return t("command.groupEntityDocuments");
      case CORE_ENTITY_TYPES.byKey.Task: return t("command.groupEntityTasks");
      case CORE_ENTITY_TYPES.byKey.EntityComment: return t("command.groupEntityComments");
      case CORE_ENTITY_TYPES.byKey.Project: return t("command.groupEntityProjects");
      case CORE_ENTITY_TYPES.byKey.Space: return t("nav.spaces");
      default: return t(
        isCustomEntityType(entityType) ? "entities.document" : `entities.${entityType}`,
      );
    }
  };
}

function resolveSearchHitTypeLabel(
  hit: CommandPaletteSearchHit,
  kindLabels: Readonly<Record<DocumentKind, string>>,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) return t("command.nodeBadge");
  if (hit.entityType === CORE_ENTITY_TYPES.byKey.Document && hit.kind) return kindLabels[hit.kind];
  return t(
    isCustomEntityType(hit.entityType) ? "entities.document" : `entities.${hit.entityType}`,
  );
}

interface EntryRenderContext {
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

type EntryRendererMap = {
  readonly [K in InternalCommandPaletteEntry["entryType"]]: (
    entry: Extract<InternalCommandPaletteEntry, { readonly entryType: K }>,
    ctx: EntryRenderContext,
  ) => React.ReactElement;
};

const ENTRY_RENDERERS: EntryRendererMap = {
  "url-clip": (entry) => (
    <div className="flex w-full min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0 text-primary">
          {entry.urlClip.loading ? (
            <Spinner className="size-4" size="sm" />
          ) : (
            <Link2Icon className="size-4" />
          )}
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-medium">{entry.urlClip.label}</span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {entry.urlClip.url}
          </span>
        </div>
      </div>
      <Kbd>↵</Kbd>
    </div>
  ),
  hit: (entry, { kindLabels, t }) => {
    const hitMatchSource = entry.matchSource ?? entry.hit.matchSource;
    const isSemanticOrHybrid = hitMatchSource === SEMANTIC_SEARCH_MODES.byKey.Hybrid || hitMatchSource === SEMANTIC_SEARCH_MODES.byKey.Semantic;
    const typeLabel = resolveSearchHitTypeLabel(entry.hit, kindLabels, t);

    return (
      <div className="flex w-full min-w-0 items-center justify-between gap-3 py-0.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className="mt-0.5 shrink-0">{renderSearchHitIcon(entry.hit)}</span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate font-medium">
              {entry.hit.title.trim() || t("common.untitled")}
            </span>
            {entry.hit.snippet && <HighlightedSnippet snippet={entry.hit.snippet} />}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          {isSemanticOrHybrid && (
            <Badge size="sm" variant={hitMatchSource === SEMANTIC_SEARCH_MODES.byKey.Hybrid ? "info" : "secondary"}>
              <SparklesIcon className="size-2.5" />
              {hitMatchSource === SEMANTIC_SEARCH_MODES.byKey.Hybrid
                ? t("command.matchSourceHybrid")
                : t("command.matchSourceSemantic")}
            </Badge>
          )}
          <span className="font-normal text-muted-foreground">{typeLabel}</span>
        </div>
      </div>
    );
  },
  document: (entry, { kindLabels, t }) => (
    <div className="flex w-full min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <DocumentKindIcon className="size-4 text-muted-foreground" kind={entry.document.kind} />
        <span className="truncate font-medium">
          {resolveDocumentDisplayTitle(entry.document, t("common.untitled"))}
        </span>
      </div>
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {kindLabels[entry.document.kind]}
      </span>
    </div>
  ),
  action: (entry) => (
    <div className="flex w-full min-w-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0 text-muted-foreground [&_svg]:text-current">
          {entry.action.icon ?? <SparklesIcon className="size-4" />}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{entry.action.label}</span>
          {entry.action.description && (
            <span className="truncate text-xs text-muted-foreground">
              {entry.action.description}
            </span>
          )}
        </div>
      </div>
      {entry.action.active || entry.action.shortcut ? (
        <div className="flex shrink-0 items-center gap-2">
          {entry.action.active ? (
            <CheckIcon
              aria-hidden="true"
              className="size-3.5 text-primary"
              data-testid="command-entry-active-check"
            />
          ) : null}
          {entry.action.shortcut ? <CommandShortcut>{entry.action.shortcut}</CommandShortcut> : null}
        </div>
      ) : null}
    </div>
  ),
};

function renderCommandEntryContent(
  entry: InternalCommandPaletteEntry,
  ctx: EntryRenderContext,
): React.ReactElement {
  switch (entry.entryType) {
    case "url-clip":
      return ENTRY_RENDERERS["url-clip"](entry, ctx);
    case "hit":
      return ENTRY_RENDERERS.hit(entry, ctx);
    case "document":
      return ENTRY_RENDERERS.document(entry, ctx);
    case "action":
      return ENTRY_RENDERERS.action(entry, ctx);
  }
}

export interface CommandEntryRowProps {
  readonly entry: InternalCommandPaletteEntry;
  readonly onSelect: (entry: InternalCommandPaletteEntry) => void;
  readonly onHover: (entryId: string) => void;
}

export function CommandEntryRow({
  entry,
  onSelect,
  onHover,
}: CommandEntryRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const kindLabels = getDocumentKindLabels(t);

  return (
    <CommandItem
      className={
        entry.entryType === "url-clip"
          ? "rounded-[var(--radius-popup-item-fit)] border border-primary/25 bg-primary/8 px-3 py-2 data-highlighted:border-primary/45 data-highlighted:bg-primary/14"
          : undefined
      }
      onClick={() => onSelect(entry)}
      onMouseEnter={() => onHover(entry.id)}
      onSelect={() => onSelect(entry)}
      value={entry.id}
    >
      {renderCommandEntryContent(entry, { kindLabels, t })}
    </CommandItem>
  );
}
