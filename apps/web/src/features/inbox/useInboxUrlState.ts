import { extractSourceDomain, inboxTabSchema } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { getInboxItemSubtitle, type InboxFilterTab, type InboxViewProps } from "./types.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

/** Filters active or snoozed inbox entries by active tab and search query. */
export function filterInboxEntries(
  activeTab: InboxFilterTab,
  filterText: string,
  unifiedItems: readonly UnifiedInboxEntry[],
  snoozedItems: readonly UnifiedInboxEntry[],
  t: TranslateFn,
): readonly UnifiedInboxEntry[] {
  const q = filterText.trim().toLowerCase();
  const baseList = activeTab === "snoozed" ? snoozedItems : unifiedItems;
  return baseList
    .filter((item) => {
      if (activeTab === "exceptions") {
        return (
          item.kind === "blocking_question" ||
          item.kind === "conflict" ||
          item.kind === "failed" ||
          item.kind === "briefing_failed" ||
          item.kind === "completed" ||
          item.kind === "attention"
        );
      }
      return activeTab === "digest"
        ? item.kind === "digest"
        : activeTab === "clips"
          ? item.kind === "clip"
          : true;
    })
    .filter((item) => {
      if (!q) return true;
      if (item.title.toLowerCase().includes(q) || getInboxItemSubtitle(item, t).toLowerCase().includes(q)) {
        return true;
      }
      if (item.kind === "clip" || item.kind === "digest") {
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
  const parsedRequestedTab = inboxTabSchema.safeParse(urlState?.tab ?? initialTab);
  const explicitRequestedTab = parsedRequestedTab.success ? parsedRequestedTab.data : undefined;

  const [sessionSelectedTab, setSessionSelectedTab] = useState<InboxFilterTab | null>(null);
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
  selectedItemIdRef.current = selectedItemId;

  const setSelectedItemId = useCallback(
    (itemId: string | null) => {
      setLocalSelectedItemId(itemId);
      if (isUrlControlled && urlState?.item !== undefined) {
        onUrlStateChange?.({ item: itemId ?? undefined });
      }
    },
    [isUrlControlled, onUrlStateChange, urlState?.item],
  );

  const setActiveTab = useCallback(
    (nextTab: InboxFilterTab) => {
      setSessionSelectedTab(nextTab);
      onUrlStateChange?.({ tab: nextTab === "exceptions" ? undefined : nextTab });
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
      target: "inbox",
      title: shareTarget.title,
      text: shareTarget.text,
      sourceUrl: shareTarget.url,
    });
    onClearShareTarget?.();
  }, [onClearShareTarget, shareTarget]);

  return {
    effectiveUrlItemId,
    explicitRequestedTab,
    sessionSelectedTab,
    filterText,
    setFilterText,
    selectedItemId,
    selectedItemIdRef,
    setLocalSelectedItemId,
    setSelectedItemId,
    setActiveTab,
    selectItemAndSyncUrl,
  };
}
