import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import type { DocumentId, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { DocumentHoverPreviewCard } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, CommandFooter, Kbd, type SemanticHue } from "@inkade/ui";
import { CommandIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import {
  HighlightedSnippet,
  type CommandSearchMode,
  type InternalCommandPaletteEntry,
} from "./command-palette-types.tsx";
import { SEMANTIC_SEARCH_MODES } from "@inkade/core";

type DocPreviewPick = Pick<
  DocumentSummary,
  "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
>;

interface PreviewRenderContext {
  readonly docById: ReadonlyMap<DocumentId, DocPreviewPick>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly onSelectEntry: (entry: InternalCommandPaletteEntry) => void;
  readonly resolveTagColor?: ((tag: string) => SemanticHue | (string & {}) | null | undefined) | undefined;
}

type PreviewRendererMap = {
  readonly [K in InternalCommandPaletteEntry["entryType"]]: (
    entry: Extract<InternalCommandPaletteEntry, { readonly entryType: K }>,
    ctx: PreviewRenderContext,
  ) => React.ReactElement;
};

const PREVIEW_RENDERERS: PreviewRendererMap = {
  document: (entry, { spaceById, onSelectEntry, resolveTagColor }) => (
    <DocumentHoverPreviewCard
      compact
      doc={entry.document}
      onOpenDocument={() => onSelectEntry(entry)}
      resolveTagColor={resolveTagColor}
      space={entry.document.spaceId ? spaceById.get(entry.document.spaceId) : undefined}
    />
  ),
  hit: (entry, { docById, spaceById, onSelectEntry, resolveTagColor }) => {
    const { hit } = entry;
    if (!hit.documentId) {
      const space = spaceById.get(hit.spaceId);
      return (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-foreground">{hit.title}</span>
            {space ? <Badge size="sm" variant="outline">{space.name}</Badge> : null}
          </div>
          {hit.snippet ? (
            <div className="rounded-md border border-border/60 bg-background/70 p-2">
              <HighlightedSnippet className="line-clamp-4 leading-relaxed" snippet={hit.snippet} />
            </div>
          ) : null}
        </div>
      );
    }

    const previewDoc = docById.get(hit.documentId) ?? {
      id: hit.documentId,
      kind: hit.kind ?? "article",
      title: hit.title,
      spaceId: hit.spaceId,
      tags: hit.tags,
      updatedAt: hit.updatedAt,
    };

    return (
      <div className="flex flex-col gap-2.5">
        <DocumentHoverPreviewCard
          compact
          doc={previewDoc}
          onOpenDocument={() => onSelectEntry(entry)}
          resolveTagColor={resolveTagColor}
          space={spaceById.get(hit.spaceId)}
        />
        {hit.snippet && (
          <div className="rounded-md border border-border/60 bg-background/70 p-2">
            <HighlightedSnippet
              className="line-clamp-4 leading-relaxed"
              snippet={hit.snippet}
            />
          </div>
        )}
      </div>
    );
  },
  action: (entry) => (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <span className="shrink-0 text-muted-foreground">
          {entry.action.icon ?? <SparklesIcon className="size-4" />}
        </span>
        <span className="min-w-0 flex-1 break-words">{entry.action.label}</span>
      </div>
      {entry.action.description && (
        <p className="text-xs leading-relaxed text-muted-foreground">{entry.action.description}</p>
      )}
      {entry.action.shortcut && (
        <div className="pt-1">
          <Kbd>{entry.action.shortcut}</Kbd>
        </div>
      )}
    </div>
  ),
  "url-clip": (entry) => (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-foreground">{entry.urlClip.label}</span>
      <span className="break-all font-mono text-[11px] text-muted-foreground">
        {entry.urlClip.url}
      </span>
    </div>
  ),
};

function renderPreviewBody(
  entry: InternalCommandPaletteEntry,
  ctx: PreviewRenderContext,
): React.ReactElement {
  switch (entry.entryType) {
    case "document":
      return PREVIEW_RENDERERS.document(entry, ctx);
    case "hit":
      return PREVIEW_RENDERERS.hit(entry, ctx);
    case "action":
      return PREVIEW_RENDERERS.action(entry, ctx);
    case "url-clip":
      return PREVIEW_RENDERERS["url-clip"](entry, ctx);
  }
}

export interface CommandPreviewPaneProps {
  readonly activeEntry: InternalCommandPaletteEntry | null;
  readonly docById: ReadonlyMap<DocumentId, DocPreviewPick>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly onSelectEntry: (entry: InternalCommandPaletteEntry) => void;
  readonly resolveTagColor?: ((tag: string) => SemanticHue | (string & {}) | null | undefined) | undefined;
}

export function CommandPreviewPane({
  activeEntry,
  docById,
  spaceById,
  onSelectEntry,
  resolveTagColor,
}: CommandPreviewPaneProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const formatShortcut = useShortcutDisplayFormatter();
  const isDocumentLike =
    activeEntry?.entryType === "document" ||
    (activeEntry?.entryType === "hit" && activeEntry.hit.documentId !== null);

  return (
    <div
      className="hidden w-72 shrink-0 flex-col justify-between gap-3 border-l border-border/70 bg-muted/20 p-3.5 md:flex"
      data-slot="command-preview-pane"
    >
      {activeEntry ? (
        renderPreviewBody(activeEntry, { docById, spaceById, onSelectEntry, resolveTagColor })
      ) : (
        <p className="text-xs text-muted-foreground">{t("command.previewEmptyHint")}</p>
      )}
      {isDocumentLike && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 -mx-3.5 -mb-3.5 px-3.5 py-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Kbd>{formatShortcut("Shift+Enter")}</Kbd>
            <span>{t("command.splitHint")}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>{formatShortcut("Mod+Enter")}</Kbd>
            <span>{t("command.previewAdeHint")}</span>
          </span>
        </div>
      )}
    </div>
  );
}

export function CommandPaletteFooter({
  hintText,
  searchMode,
  inSubPanel = false,
}: {
  readonly hintText?: string | undefined;
  readonly searchMode: CommandSearchMode;
  readonly inSubPanel?: boolean | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const fallbackTitle =
    searchMode === SEMANTIC_SEARCH_MODES.byKey.Hybrid || searchMode === SEMANTIC_SEARCH_MODES.byKey.Semantic
      ? t("command.footerTitleHybrid")
      : t("command.footerTitle");

  return (
    <CommandFooter className="flex-nowrap gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <CommandIcon className="size-3.5 shrink-0" />
        <span className="truncate">{hintText ?? fallbackTitle}</span>
      </div>
      <div className="hidden shrink-0 flex-nowrap items-center gap-x-2.5 whitespace-nowrap sm:flex">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd><span>{t("command.navigateHint")}</span></span>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd><span>{inSubPanel ? t("cmdk.applyHint") : t("command.openHint")}</span></span>
        {inSubPanel ? (
          <span className="flex items-center gap-1"><Kbd>←</Kbd><span>{t("cmdk.backHint")}</span></span>
        ) : (
          <span className="flex items-center gap-1"><Kbd>Esc</Kbd><span>{t("command.closeHint")}</span></span>
        )}
      </div>
    </CommandFooter>
  );
}
