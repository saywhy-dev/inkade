import { matchTemplateForPage } from "@inkade/clipper-core/templates/matcher";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { PageExtractionBundle } from "@inkade/clipper-core/utils";
import type { ClipperTemplate, SpaceId } from "@inkade/core";
import {
  createClipperSdkClient,
  lookupClipState,
  resolveClipperConnection,
} from "../../core/connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { saveCachedWorkspaceTags } from "../../shared/storage/tag-cache.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { sendMessageEnsuringScript } from "../../shared/webext.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import type { SidePanelCaptureDraft } from "./sidepanel-draft-isolation.ts";

export function buildContextSwitchPatch(
  tab: ReturnType<typeof useSidePanelStore.getState>["activeTab"],
  restoredDraft: SidePanelCaptureDraft,
  restoredAdeDraft: string,
  scopeChanged: boolean,
): Partial<ReturnType<typeof useSidePanelStore.getState>> {
  return {
    activeTab: tab,
    extracted: null,
    selection: null,
    lookup: null,
    matchedTemplateName: "",
    clipping: false,
    savingMeta: false,
    creatingHighlight: false,
    adeSubmitting: false,
    busyHlId: null,
    pendingDeleteHl: null,
    noteDrafts: { ...restoredDraft.noteDrafts },
    noteSaveStates: {},
    driftedHighlightIds: [],
    clipTitleDraft: restoredDraft.titleDraft,
    clipTagsDraft: [...restoredDraft.tagsDraft],
    spaceId: restoredDraft.spaceId,
    appendToDaily: restoredDraft.appendToDaily,
    selectionHighlightNote: restoredDraft.selectionHighlightNote,
    selectionHighlightColor: restoredDraft.selectionHighlightColor,
    relatedQuery: "",
    relatedQueryEdited: false,
    relatedHits: [],
    relatedLoading: false,
    relatedError: "",
    relatedFallbackHint: "",
    adePrompt: restoredAdeDraft,
    adeUndoPreviousPrompt: null,
    status: null,
    ...(scopeChanged ? { spaces: [], tagSuggestions: [] } : {}),
  };
}

export async function extractTabBundleForSidePanel(
  tabId: number,
  storedTemplates: readonly ClipperTemplate[] | null,
): Promise<{
  readonly extracted: PageExtractionBundle["article"] | null;
  readonly selection: PageExtractionBundle["selection"] | null;
  readonly matchedTemplateName: string;
}> {
  const templates =
    storedTemplates && storedTemplates.length > 0 ? storedTemplates : BUILTIN_CLIPPER_TEMPLATES;
  const bundle = await sendMessageEnsuringScript<PageExtractionBundle>(
    tabId,
    "content-extractor.js",
    { type: CLIPPER_MESSAGES.extractBundle },
  );
  if (!bundle?.article) {
    return { extracted: null, selection: null, matchedTemplateName: "" };
  }
  const matched = matchTemplateForPage(templates, {
    url: bundle.article.url,
    schemaTypes: bundle.article.meta.schemaTypes,
  });
  return {
    extracted: bundle.article,
    selection: bundle.selection,
    matchedTemplateName: matched.template?.name ?? "",
  };
}

export interface SidePanelLookupHydration {
  readonly lookup: Awaited<ReturnType<typeof lookupClipState>>;
  readonly noteDrafts: Record<string, string>;
  readonly nextSpaces?: ReturnType<typeof useSidePanelStore.getState>["spaces"] | undefined;
  readonly fallbackSpaceId?: SpaceId | undefined;
}

export async function fetchSidePanelLookupHydration(input: {
  readonly cfg: ClipperSettings;
  readonly tabUrl: string;
  readonly dirtyNoteIds: ReadonlySet<string>;
  readonly spaceEdited: boolean;
  readonly isStale: () => boolean;
  readonly scopeKey: string;
  readonly activeScopeKeyRef: { readonly current: string };
  readonly patch: ReturnType<typeof useSidePanelStore.getState>["patch"];
}): Promise<SidePanelLookupHydration | null> {
  const { cfg, tabUrl, dirtyNoteIds, spaceEdited, isStale, scopeKey, activeScopeKeyRef, patch } =
    input;
  const client = createClipperSdkClient(cfg);
  const spacesEmpty = useSidePanelStore.getState().spaces.length === 0;
  const [res, conn] = await Promise.all([
    lookupClipState(client, tabUrl),
    spacesEmpty
      ? resolveClipperConnection(client).catch((err) => {
          console.warn("[Inkade Clipper] Failed to load spaces in sidepanel:", err);
          return null;
        })
      : Promise.resolve(null),
  ]);
  if (isStale()) return null;

  const prevDrafts = useSidePanelStore.getState().noteDrafts;
  const currentSpaceId = useSidePanelStore.getState().spaceId;
  const noteDrafts: Record<string, string> = {};
  for (const hl of res.comments) {
    noteDrafts[hl.id] = dirtyNoteIds.has(hl.id)
      ? (prevDrafts[hl.id] ?? hl.bodyMarkdown)
      : hl.bodyMarkdown;
  }
  const nextSpaces = conn ? conn.visibleSpaces.filter((s) => s.archivedAt === null) : undefined;
  let fallbackSpaceId: SpaceId | undefined;
  if (!spaceEdited && !currentSpaceId) {
    if (conn && !cfg.defaultSpaceId && conn.defaultSpaceId) {
      fallbackSpaceId = conn.defaultSpaceId;
    } else if (res.found && res.document) {
      fallbackSpaceId = res.document.spaceId;
    }
  }

  void client.workspace
    .summary()
    .then((sum) => {
      if (activeScopeKeyRef.current !== scopeKey) return;
      return saveCachedWorkspaceTags(sum.tags, scopeKey).then(() => {
        if (activeScopeKeyRef.current !== scopeKey) return;
        patch({ tagSuggestions: sum.tags });
      });
    })
    .catch((err) => {
      console.warn("[Inkade Clipper] Failed to refresh workspace tags in sidepanel:", err);
    });

  return { lookup: res, noteDrafts, nextSpaces, fallbackSpaceId };
}

export function buildHydratedLookupPatch(
  hydrated: SidePanelLookupHydration,
  editedFlags: { readonly titleEdited: boolean; readonly tagsEdited: boolean },
): Partial<ReturnType<typeof useSidePanelStore.getState>> {
  const { lookup: res, noteDrafts, nextSpaces, fallbackSpaceId } = hydrated;
  return {
    connectionStatus: "connected",
    connectionError: "",
    lookup: res,
    noteDrafts,
    ...(res.found && res.document && !editedFlags.titleEdited
      ? { clipTitleDraft: res.document.title }
      : {}),
    ...(res.found && res.document && !editedFlags.tagsEdited
      ? { clipTagsDraft: [...res.document.tags] }
      : {}),
    ...(nextSpaces ? { spaces: nextSpaces } : {}),
    ...(fallbackSpaceId ? { spaceId: fallbackSpaceId } : {}),
  };
}
