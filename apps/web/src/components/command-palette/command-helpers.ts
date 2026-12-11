import {
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { readStorageJson, writeStorageJson } from "../../lib/storage.ts";
import type {
  CommandPaletteAction,
  CommandPaletteGroup,
  CommandPaletteSearchHit,
  CommandPaletteUrlClipAction,
  InternalCommandPaletteEntry,
  InternalCommandPaletteGroup,
} from "./command-palette-types.tsx";

const COMMAND_RECENT_VISITS_KEY = "inkade:command:recent-visits:v1";

function getBrowserLocalStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

export function readRecentVisitMap(): Readonly<Record<string, number>> {
  const parsed = readStorageJson<unknown>(getBrowserLocalStorage(), COMMAND_RECENT_VISITS_KEY);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const result: Record<string, number> = {};
  for (const [docId, value] of Object.entries(parsed)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      result[docId] = value;
    }
  }
  return result;
}

export function recordRecentDocVisit(docId: string): void {
  if (!docId) return;
  const storage = getBrowserLocalStorage();
  if (!storage) return;
  const prev = readRecentVisitMap();
  const nextEntries = Object.entries({ ...prev, [docId]: Date.now() })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40);
  writeStorageJson(storage, COMMAND_RECENT_VISITS_KEY, Object.fromEntries(nextEntries));
}

export function matchSpaceByQuery(
  spaces: readonly Space[],
  rawQuery: string | null | undefined,
): Space | null {
  const q = rawQuery?.trim().toLowerCase() ?? "";
  if (!q) return null;
  return (
    spaces.find((space) => space.slug.toLowerCase() === q || space.name.toLowerCase() === q) ??
    spaces.find(
      (space) => space.name.toLowerCase().includes(q) || space.slug.toLowerCase().includes(q),
    ) ??
    null
  );
}

export function isBlankDailyDoc(doc: DocumentSummary): boolean {
  if (!doc.dailyDate || doc.pinned || doc.unreadAgentUpdate || doc.tags.length > 0) {
    return false;
  }
  const stripped = doc.excerpt
    .replace(/^#?\s*\d{4}-\d{2}-\d{2}[^\n]*\n*/u, "")
    .trim();
  return stripped.length === 0;
}

export function parseTodoQuickAddQuery(rawQuery: string): string | null {
  const match = rawQuery.trim().match(/^(?:\/todo|todo|待办)\s+(.+)$/iu);
  const title = match?.[1]?.trim() ?? "";
  return title.length > 0 ? title : null;
}

function toActionEntry(action: CommandPaletteAction): InternalCommandPaletteEntry {
  return {
    id: `action:${action.id}`,
    entryType: "action",
    label: action.label,
    action,
  };
}

function matchesCommandAction(
  action: CommandPaletteAction,
  normalizedFilter: string,
  isCommandMode: boolean,
): boolean {
  if (!isCommandMode && action.alwaysShow) return true;
  if (!normalizedFilter) return true;
  if (action.label.toLowerCase().includes(normalizedFilter)) return true;
  if (action.description?.toLowerCase().includes(normalizedFilter)) return true;
  return action.keywords?.some((kw) => kw.toLowerCase().includes(normalizedFilter)) ?? false;
}

function isHighRelevanceCommand(action: CommandPaletteAction, normalizedFilter: string): boolean {
  if (!normalizedFilter) return false;
  if (action.alwaysShow) return true;
  const allowSingleChar = normalizedFilter.length >= 2 || /[^\u0000-\u007f]/.test(normalizedFilter);
  if (!allowSingleChar) return false;
  if (action.label.toLowerCase().includes(normalizedFilter)) return true;
  return action.keywords?.some((kw) => kw.toLowerCase() === normalizedFilter) ?? false;
}

function scoreCommandRelevance(action: CommandPaletteAction, normalizedFilter: string): number {
  const submenuBonus = action.submenu && action.submenu.length > 0 ? -0.5 : 0;
  if (action.alwaysShow) return submenuBonus;
  if (action.label.toLowerCase().includes(normalizedFilter)) return 1 + submenuBonus;
  return 2 + submenuBonus;
}

function appendActionEntries(
  target: InternalCommandPaletteGroup[],
  actions: readonly CommandPaletteAction[],
  fallbackGroupLabel: string,
): { readonly groupedCount: number } {
  if (actions.length === 0) return { groupedCount: 0 };
  const grouped = new Map<string, InternalCommandPaletteEntry[]>();
  const ungrouped: InternalCommandPaletteEntry[] = [];
  for (const action of actions) {
    const entry = toActionEntry(action);
    if (!action.group) {
      ungrouped.push(entry);
      continue;
    }
    const bucket = grouped.get(action.group);
    if (bucket) bucket.push(entry);
    else grouped.set(action.group, [entry]);
  }
  for (const [value, items] of grouped) target.push({ value, items });
  if (ungrouped.length > 0) target.push({ value: fallbackGroupLabel, items: ungrouped });
  return { groupedCount: grouped.size };
}

export function buildCommandPaletteGroups(params: {
  readonly isCommandMode: boolean;
  readonly normalizedFilter: string;
  readonly urlClipAction: CommandPaletteUrlClipAction | null;
  readonly extraGroups: readonly CommandPaletteGroup[];
  readonly searchHits: readonly CommandPaletteSearchHit[];
  readonly recentDocuments: readonly Pick<
    DocumentSummary,
    "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
  >[];
  readonly bypassDocumentFilter: boolean;
  readonly actions: readonly CommandPaletteAction[];
  readonly untitledLabel: string;
  readonly labels: {
    readonly groupUrlClip: string;
    readonly groupSearchResults: string;
    readonly groupRecentDocs: string;
    readonly groupQuickActions: string;
  };
}): readonly InternalCommandPaletteGroup[] {
  const result: InternalCommandPaletteGroup[] = [];
  const filteredActions = params.actions.filter((action) =>
    matchesCommandAction(action, params.normalizedFilter, params.isCommandMode),
  );

  if (params.isCommandMode) {
    appendActionEntries(result, filteredActions, params.labels.groupQuickActions);
    return result;
  }

  if (params.urlClipAction) {
    result.push({
      value: params.labels.groupUrlClip,
      items: [{
        id: `url-clip:${params.urlClipAction.url}`,
        entryType: "url-clip",
        label: params.urlClipAction.label,
        urlClip: params.urlClipAction,
      }],
    });
  }
  for (const extra of params.extraGroups) {
    if (extra.items.length > 0) result.push(extra);
  }

  const isSearching = params.normalizedFilter.length > 0;
  let remainingActions = filteredActions;

  if (isSearching) {
    const promoted = filteredActions
      .filter((a) => isHighRelevanceCommand(a, params.normalizedFilter))
      .sort((a, b) => scoreCommandRelevance(a, params.normalizedFilter) - scoreCommandRelevance(b, params.normalizedFilter));
    const promotedIds = new Set(promoted.map((a) => a.id));
    remainingActions = filteredActions.filter((a) => !promotedIds.has(a.id));
    appendActionEntries(result, promoted, params.labels.groupQuickActions);
  } else {
    // Contextual groups (e.g. current document actions) pin at the very top above recent docs.
    const contextualActions = filteredActions.filter((a) => Boolean(a.group));
    remainingActions = filteredActions.filter((a) => !a.group);
    appendActionEntries(result, contextualActions, params.labels.groupQuickActions);
  }

  if (params.searchHits.length > 0) {
    result.push({
      value: params.labels.groupSearchResults,
      items: params.searchHits.map((hit) => ({
        id: `hit:${hit.entityType}:${hit.documentId}:${hit.nodeId ?? "doc"}`,
        entryType: "hit",
        label: hit.title.trim() || params.untitledLabel,
        hit,
        matchSource: hit.matchSource,
      })),
    });
  }

  const filteredRecent = (
    params.bypassDocumentFilter
      ? params.recentDocuments
      : params.recentDocuments.filter(
          (doc) =>
            !params.normalizedFilter ||
            resolveDocumentDisplayTitle(doc, params.untitledLabel).toLowerCase().includes(params.normalizedFilter),
        )
  ).slice(0, 8);

  if (filteredRecent.length > 0) {
    result.push({
      value: params.labels.groupRecentDocs,
      items: filteredRecent.map((doc) => ({
        id: `doc:${doc.id}`,
        entryType: "document",
        label: resolveDocumentDisplayTitle(doc, params.untitledLabel),
        document: doc,
      })),
    });
  }

  appendActionEntries(result, remainingActions, params.labels.groupQuickActions);
  return result;
}
