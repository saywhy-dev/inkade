import { extractSourceDomain, QUICK_CAPTURE_DESTINATIONS, QUICK_CAPTURE_INTENTS } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { inboxUrlTabSchema } from "../shell/route-search.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import { filterInboxUnreadOnly, matchesInboxFilterRules } from "./inbox-filter-rules.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import {
  getInboxItemSubtitle,
  isDocBackedInboxItem,
  isExceptionInboxItem,
  isSystemInboxItem,
} from "./inbox-kind-registry.ts";
import type { InboxFilterTab, InboxViewProps } from "./types.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface FilterInboxEntriesOptions {
  readonly rules?: readonly ActiveFilterRule[] | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly nowMs?: number | undefined;
}

/** Filters active or snoozed inbox entries by active tab, unread-only, rules, and search query. */
export function filterInboxEntries(
  activeTab: InboxFilterTab,
  filterText: string,
  unifiedItems: readonly UnifiedInboxEntry[],
  snoozedItems: readonly UnifiedInboxEntry[],
  t: TranslateFn,
  options: FilterInboxEntriesOptions = {},
): readonly UnifiedInboxEntry[] {
  const q = filterText.trim().toLowerCase();
  const rules = options.rules ?? [];
  const baseList = filterInboxUnreadOnly(
    activeTab === "snoozed" ? snoozedItems : unifiedItems,
    options.unreadOnly === true,
  );
  return baseList
    .filter((item) => {
      if (activeTab === "system") return isSystemInboxItem(item);
      if (activeTab === "exceptions") {
        return isExceptionInboxItem(item) && !isSystemInboxItem(item) && item.kind !== "completed";
      }
      if (activeTab === "digest") {
        return item.kind === "digest" || item.kind === "completed" || item.kind === "comment_reply";
      }
      if (activeTab === "clips") return item.kind === "clip";
      return true;
    })
    .filter((item) => matchesInboxFilterRules(item, rules, options.nowMs))
    .filter((item) => {
      if (!q) return true;
      if (item.title.toLowerCase().includes(q) || getInboxItemSubtitle(item, t).toLowerCase().includes(q)) {
        return true;
      }
      if (item.kind === "comment_reply") {
        return (
          item.commentReply.quote.toLowerCase().includes(q) ||
          item.commentReply.bodyMarkdown.toLowerCase().includes(q) ||
          item.commentReply.authorName.toLowerCase().includes(q)
        );
      }
      if (isDocBackedInboxItem(item)) {
        const domain = extractSourceDomain(item.doc.sourceUrl) ?? "";
        return domain.toLowerCase().includes(q) || item.doc.tags.some((tag) => tag.toLowerCase().includes(q));
      }
      return false;
    });
}

/** Manages inbox tab, search filter, selected item ID, URL synchronization, and share-target capture. */
export function useInboxUrlState({
  shareTarget,
  initialTab,
  initialQuery,
  initialItemId,
  urlState,
  onUrlStateChange,
  onClearShareTarget,
}: Pick<
  InboxViewProps,
  | "shareTarget"
  | "initialTab"
  | "initialQuery"
  | "initialItemId"
  | "urlState"
  | "onUrlStateChange"
  | "onClearShareTarget"
>) {
  const isUrlControlled = Boolean(onUrlStateChange);
  const effectiveUrlQuery = urlState?.q ?? initialQuery;
  const effectiveUrlItemId = urlState?.item ?? initialItemId;
  const parsedUrlTab = inboxUrlTabSchema.safeParse(urlState?.tab);
  const parsedInitialTab = inboxUrlTabSchema.safeParse(initialTab);
  const explicitUrlTab = parsedUrlTab.success ? parsedUrlTab.data : undefined;
  const initialFallbackTab = parsedInitialTab.success ? parsedInitialTab.data : undefined;

  const [sessionSelectedTab, setSessionSelectedTab] = useState<InboxFilterTab | null>(
    () => explicitUrlTab ?? initialFallbackTab ?? null,
  );
  const prevUrlTabRef = useRef<string | undefined>(urlState?.tab);
  const lastWrittenUrlTabRef = useRef<string | undefined>(urlState?.tab);
  const hasWrittenUrlTabRef = useRef(false);
  useLayoutEffect(() => {
    if (urlState?.tab === prevUrlTabRef.current) return;
    prevUrlTabRef.current = urlState?.tab;
    if (hasWrittenUrlTabRef.current && urlState?.tab === lastWrittenUrlTabRef.current) {
      return;
    }
    const nextUrlTab = inboxUrlTabSchema.safeParse(urlState?.tab);
    setSessionSelectedTab(nextUrlTab.success ? nextUrlTab.data : null);
  }, [urlState?.tab]);

  const [localFilterText, setLocalFilterText] = useState<string>(() => effectiveUrlQuery ?? "");
  const [localSelectedItemId, setLocalSelectedItemId] = useState<string | null>(
    () => effectiveUrlItemId ?? null,
  );
  const shareHandledRef = useRef(false);

  const filterText = isUrlControlled ? (effectiveUrlQuery ?? "") : localFilterText;
  const selectedItemId = isUrlControlled
    ? (effectiveUrlItemId ?? localSelectedItemId)
    : localSelectedItemId;

  const selectedItemIdRef = useRef<string | null>(selectedItemId);
  useLayoutEffect(() => {
    selectedItemIdRef.current = selectedItemId;
  }, [selectedItemId]);

  const setSelectedItemId = useCallback(
    (itemId: string | null) => {
      setLocalSelectedItemId(itemId);
      const nextItem = itemId ?? undefined;
      if (isUrlControlled && urlState?.item !== nextItem) {
        onUrlStateChange?.({ item: nextItem });
      }
    },
    [isUrlControlled, onUrlStateChange, urlState?.item],
  );

  const setActiveTab = useCallback(
    (nextTab: InboxFilterTab) => {
      setSessionSelectedTab(nextTab);
      const tabParam = nextTab === "exceptions" ? undefined : nextTab;
      hasWrittenUrlTabRef.current = true;
      lastWrittenUrlTabRef.current = tabParam;
      onUrlStateChange?.({ tab: tabParam });
    },
    [onUrlStateChange],
  );

  const setFilterText = useCallback(
    (nextText: string) => {
      setLocalFilterText(nextText);
      onUrlStateChange?.({ q: nextText.length > 0 ? nextText : undefined });
    },
    [onUrlStateChange],
  );

  const resetFiltersAndTab = useCallback(
    (
      nextTab: InboxFilterTab,
      opts?: {
        readonly syncFilterParam?: boolean | undefined;
        readonly syncUnreadOnly?: boolean | undefined;
      },
    ) => {
      setLocalFilterText("");
      setSessionSelectedTab(nextTab);
      const tabParam = nextTab === "exceptions" ? undefined : nextTab;
      hasWrittenUrlTabRef.current = true;
      lastWrittenUrlTabRef.current = tabParam;
      onUrlStateChange?.({
        q: undefined,
        tab: tabParam,
        ...(opts?.syncFilterParam ? { filter: undefined } : {}),
        ...(opts?.syncUnreadOnly ? { unreadOnly: undefined } : {}),
      });
    },
    [onUrlStateChange],
  );

  const selectItemAndSyncUrl = useCallback(
    (itemId: string | null) => {
      setLocalSelectedItemId(itemId);
      onUrlStateChange?.({ item: itemId ?? undefined });
    },
    [onUrlStateChange],
  );

  useEffect(() => {
    if (shareHandledRef.current || !shareTarget) return;
    if (!shareTarget.title && !shareTarget.text && !shareTarget.url) return;
    shareHandledRef.current = true;
    useWorkspaceShellStore.getState().openQuickCapture({
      intent: QUICK_CAPTURE_INTENTS.byKey.Note,
      destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox,
      title: shareTarget.title,
      text: shareTarget.text,
      sourceUrl: shareTarget.url,
    });
    onClearShareTarget?.();
  }, [onClearShareTarget, shareTarget]);

  return {
    effectiveUrlItemId,
    explicitRequestedTab: explicitUrlTab ?? initialFallbackTab,
    sessionSelectedTab,
    filterText,
    setFilterText,
    selectedItemId,
    selectedItemIdRef,
    setLocalSelectedItemId,
    setSelectedItemId,
    setActiveTab,
    resetFiltersAndTab,
    selectItemAndSyncUrl,
  };
}
