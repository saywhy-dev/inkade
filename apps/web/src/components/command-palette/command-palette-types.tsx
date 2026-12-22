import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type SearchHit,
  type SemanticSearchMode,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { cn, type SemanticHue } from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { parseHighlightSegments } from "./command-highlight.ts";

export type CommandSearchMode = SemanticSearchMode;
export type CommandHitMatchSource = SemanticSearchMode;

export type CommandPaletteSearchHit = SearchHit & {
  readonly matchSource?: CommandHitMatchSource | undefined;
};

export interface CommandPaletteUrlClipAction {
  readonly url: string;
  readonly label: string;
  readonly loading?: boolean | undefined;
  readonly onClip: () => void;
}

export interface CommandPaletteSubAction {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly shortcut?: string | undefined;
  readonly keywords?: readonly string[] | undefined;
  readonly active?: boolean | undefined;
  readonly onSelect: () => void;
}

export interface CommandPaletteAction {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly keywords?: readonly string[] | undefined;
  readonly active?: boolean | undefined;
  readonly alwaysShow?: boolean | undefined;
  /** Optional group heading; grouped actions are pinned above the generic quick-action list. */
  readonly group?: string | undefined;
  /**
   * Second-level panel pushed inside the palette (never a full-page navigation).
   * Actions carrying a submenu keep the palette open and swap the list in place.
   */
  readonly submenu?: readonly CommandPaletteSubAction[] | undefined;
  readonly onSelect: () => void;
}

export interface CommandPaletteFilterChip {
  readonly key: string;
  readonly label: string;
}

export interface CommandPaletteScopeLockChip {
  readonly label: string;
  readonly color?: string | undefined;
  readonly icon?: string | undefined;
  readonly onClear: () => void;
}

export type CommandPaletteEntry =
  | {
      readonly id: string;
      readonly entryType: "hit";
      readonly label: string;
      readonly hit: CommandPaletteSearchHit;
      readonly matchSource?: CommandHitMatchSource | undefined;
    }
  | {
      readonly id: string;
      readonly entryType: "document";
      readonly label: string;
      readonly document: Pick<
        DocumentSummary,
        "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
      >;
    }
  | {
      readonly id: string;
      readonly entryType: "action";
      readonly label: string;
      readonly action: CommandPaletteAction;
    };

export type InternalCommandPaletteEntry =
  | CommandPaletteEntry
  | {
      readonly id: string;
      readonly entryType: "url-clip";
      readonly label: string;
      readonly urlClip: CommandPaletteUrlClipAction;
    };

export interface CommandPaletteGroup {
  readonly value: string;
  readonly items: readonly CommandPaletteEntry[];
}

export interface InternalCommandPaletteGroup {
  readonly value: string;
  readonly items: readonly InternalCommandPaletteEntry[];
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onClearQueryAndFilters?: (() => void) | undefined;
  readonly filterText?: string | undefined;
  readonly activeFilters?: readonly CommandPaletteFilterChip[] | undefined;
  readonly scopeLockChip?: CommandPaletteScopeLockChip | null | undefined;
  readonly onTabAction?: ((activeEntry: CommandPaletteEntry | null) => boolean) | undefined;
  readonly onBackspaceEmpty?: (() => boolean) | undefined;
  readonly searchHits?: readonly CommandPaletteSearchHit[] | undefined;
  readonly recentDocuments?: readonly Pick<
    DocumentSummary,
    "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
  >[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly selectedSpaceId?: SpaceId | null | undefined;
  readonly onToggleSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly availableTags?: readonly string[] | undefined;
  readonly selectedTag?: string | null | undefined;
  readonly onToggleTag?: ((tag: string) => void) | undefined;
  readonly bypassDocumentFilter?: boolean | undefined;
  readonly actions?: readonly CommandPaletteAction[] | undefined;
  readonly extraGroups?: readonly CommandPaletteGroup[] | undefined;
  readonly loading?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly hintText?: string | undefined;
  readonly searchMode?: CommandSearchMode | undefined;
  readonly onSearchModeChange?: ((mode: CommandSearchMode) => void) | undefined;
  readonly semanticFallbackError?: string | null | undefined;
  readonly urlClipAction?: CommandPaletteUrlClipAction | null | undefined;
  readonly onSelectHit?: ((hit: CommandPaletteSearchHit) => void) | undefined;
  readonly onSelectDocument?: ((documentId: DocumentId) => void) | undefined;
  readonly onOpenInSplit?: ((documentId: DocumentId) => void) | undefined;
  readonly onOpenInSidePeek?: ((documentId: DocumentId) => void) | undefined;
  readonly onDispatchAde?: ((documentId: DocumentId, title: string) => void) | undefined;
  readonly resolveTagColor?: ((tag: string) => SemanticHue | (string & {}) | null | undefined) | undefined;
  readonly className?: string | undefined;
}

export function extractHighlightedEntryId(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) {
    return typeof value.id === "string" ? value.id : null;
  }
  return null;
}

export function getEntryDocumentTarget(
  entry: InternalCommandPaletteEntry | null,
  untitledFallback: string,
): { readonly documentId: DocumentId; readonly title: string } | null {
  if (!entry) return null;
  if (entry.entryType === "hit") {
    if (!entry.hit.documentId) return null;
    return { documentId: entry.hit.documentId, title: entry.hit.title.trim() || untitledFallback };
  }
  if (entry.entryType === "document") {
    return {
      documentId: entry.document.id,
      title: resolveDocumentDisplayTitle(entry.document, untitledFallback),
    };
  }
  return null;
}

export function HighlightedSnippet({
  snippet,
  className,
}: {
  readonly snippet: string;
  readonly className?: string | undefined;
}): React.ReactElement {
  const segments = useMemo(() => parseHighlightSegments(snippet), [snippet]);
  return (
    <span className={cn("line-clamp-1 text-xs text-muted-foreground", className)}>
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <mark className="inkade-highlight" key={idx}>
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
}
