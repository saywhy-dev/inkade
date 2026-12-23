import { asOutlineNodeId, extractSlashTrigger, extractWikilinkTrigger } from "@inkade/core/pure";
import type { DocumentId, OutlineNode } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { EditorView } from "@tiptap/pm/view";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { computeMentionDateCandidates } from "../../core/triggers/trigger-date-items.ts";
import {
  filterAndSortCommands,
  rankObjectCandidates,
} from "../../core/triggers/command-match.ts";
import { extractBlockRefTrigger, extractTagTrigger } from "../outline-diff-ops.ts";
import { getOutlineItemAttrs } from "../outline-schema.ts";
import {
  buildOutlineSlashCommands,
  executeOutlineSlashCommand,
} from "./outline-slash-registry.tsx";
import { extractOutlineAtTrigger, findEnclosingOutlineItem } from "./pm-helpers.ts";
import type {
  ActiveTrigger,
  OutlineLatestState,
  OutlineTriggerItem,
  ProseMirrorWorkspaceDocSummary,
} from "./types.ts";

export interface UseOutlineTriggersOptions {
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly documentId: DocumentId;
  readonly activeNodes: readonly OutlineNode[];
  readonly workspaceDocs: readonly ProseMirrorWorkspaceDocSummary[];
  readonly allKnownTags: readonly string[];
  readonly hasMirrorHandler?: boolean | undefined;
  readonly hasDispatchHandler?: boolean | undefined;
  readonly hasPromoteHandler?: boolean | undefined;
  readonly ensurePersistedNode?:
    | ((itemPos: number, knownNodeId?: string | null) => Promise<OutlineNode | null>)
    | undefined;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

const MENTION_DATE_META = {
  "date-today": {
    labelKey: "editor.mentionTodayLabel",
    keywords: "today 今天 今日 jt jr rq",
  },
  "date-tomorrow": {
    labelKey: "editor.mentionTomorrowLabel",
    keywords: "tomorrow 明天 明日 mt mr rq",
  },
  "date-next-monday": {
    labelKey: "editor.mentionNextMondayLabel",
    keywords: "monday 下周一 下周 周一 xzy xz zy rq",
  },
} as const;

export function useOutlineTriggers({
  viewRef,
  latestRef,
  documentId,
  activeNodes,
  workspaceDocs,
  allKnownTags,
  hasMirrorHandler = false,
  hasDispatchHandler = false,
  hasPromoteHandler = false,
  ensurePersistedNode,
  t,
}: UseOutlineTriggersOptions) {
  const [activeTrigger, setActiveTrigger] = useState<ActiveTrigger | null>(null);
  const [triggerIndex, setTriggerIndex] = useState(0);
  const activeTriggerRef = useRef<ActiveTrigger | null>(null);

  const slashCommands = useMemo(
    () =>
      buildOutlineSlashCommands(t, {
        hasMirrorHandler,
        hasDispatchHandler,
        hasPromoteHandler,
      }),
    [t, hasMirrorHandler, hasDispatchHandler, hasPromoteHandler],
  );

  const updateTriggerFromView = useCallback(
    (view: EditorView) => {
      if (view.composing || latestRef.current.readOnly) {
        setActiveTrigger(null);
        return;
      }
      const { selection } = view.state;
      if (!selection.empty) {
        setActiveTrigger(null);
        return;
      }
      const info = findEnclosingOutlineItem(selection.$from);
      if (!info || info.isNote) {
        setActiveTrigger(null);
        return;
      }

      const text = info.textNode.textContent;
      const offset = selection.$from.parentOffset;
      const paraStart = info.textPos + 1;
      const coords = view.coordsAtPos(selection.from);

      const detectors: ReadonlyArray<{
        readonly kind: ActiveTrigger["kind"];
        readonly match: { readonly startIndex: number; readonly query: string } | null;
      }> = [
        { kind: "wikilink", match: extractWikilinkTrigger(text, offset) },
        { kind: "blockref", match: extractBlockRefTrigger(text, offset) },
        { kind: "at", match: extractOutlineAtTrigger(text, offset) },
        { kind: "tag", match: extractTagTrigger(text, offset) },
        { kind: "slash", match: extractSlashTrigger(text, offset) },
      ];

      for (const { kind, match } of detectors) {
        if (match) {
          setActiveTrigger({
            kind,
            itemPos: info.itemPos,
            paraStart,
            startOffset: match.startIndex,
            endOffset: offset,
            query: match.query,
            coords,
          });
          setTriggerIndex(0);
          return;
        }
      }
      setActiveTrigger(null);
    },
    [latestRef],
  );

  const filteredTriggerItems = useMemo<readonly OutlineTriggerItem[]>(() => {
    if (!activeTrigger) return [];
    const q = activeTrigger.query.trim().toLowerCase();

    if (activeTrigger.kind === "slash") {
      return filterAndSortCommands(slashCommands, activeTrigger.query)
        .slice(0, 10)
        .map((cmd) => ({ type: "slash" as const, cmd }));
    }

    if (activeTrigger.kind === "at") {
      const items: OutlineTriggerItem[] = [];
      for (const c of computeMentionDateCandidates()) {
        const meta = MENTION_DATE_META[c.id];
        const label = t(meta.labelKey);
        if (!q || label.toLowerCase().includes(q) || c.isoDate.includes(q) || meta.keywords.includes(q)) {
          items.push({ type: "at-date", id: c.id, isoDate: c.isoDate, label });
        }
      }

      if (latestRef.current.onDispatchToAde && (!q || "ade agent thread 绑定派单 bd pd".includes(q))) {
        items.push({ type: "at-ade" });
      }

      const rankedDocs = rankObjectCandidates(workspaceDocs, activeTrigger.query, {
        excludeId: documentId,
        limit: 6,
      });
      for (const doc of rankedDocs) {
        items.push({ type: "at-doc", doc });
      }
      return items;
    }

    if (activeTrigger.kind === "wikilink") {
      const rankedDocs = rankObjectCandidates(workspaceDocs, activeTrigger.query, {
        excludeId: documentId,
        limit: 8,
      });
      return rankedDocs.map((doc) => ({ type: "wikilink" as const, doc }));
    }

    if (activeTrigger.kind === "blockref") {
      return activeNodes
        .filter(
          (n) =>
            !q ||
            n.contentText.toLowerCase().includes(q) ||
            n.id.toLowerCase().includes(q),
        )
        .slice(0, 8)
        .map((node) => ({ type: "blockref" as const, node }));
    }

    const matchingTags = allKnownTags.filter((tag) => !q || tag.toLowerCase().includes(q)).slice(0, 8);
    if (q && !matchingTags.some((tItem) => tItem.toLowerCase() === q)) {
      matchingTags.push(activeTrigger.query.trim());
    }
    return matchingTags.map((tag) => ({ type: "tag" as const, tag }));
  }, [activeNodes, activeTrigger, allKnownTags, documentId, latestRef, slashCommands, t, workspaceDocs]);

  const triggerSelectionRef = useRef<{
    items: readonly OutlineTriggerItem[];
    index: number;
    apply: (itemIndex: number) => void;
  }>({ items: [], index: 0, apply: () => {} });

  const applyTriggerOption = useCallback(
    (itemIndex: number) => {
      const view = viewRef.current;
      const trig = activeTriggerRef.current;
      const entry = filteredTriggerItems[itemIndex];
      if (!view || !trig || !entry) return;

      const from = trig.paraStart + trig.startOffset;
      const to = trig.paraStart + trig.endOffset;

      if (entry.type === "at-date") {
        view.dispatch(view.state.tr.insertText(`[[${entry.isoDate}]] `, from, to));
        view.focus();
        setActiveTrigger(null);
        return;
      }

      if (entry.type === "at-doc" || entry.type === "wikilink") {
        view.dispatch(view.state.tr.insertText(`[[${entry.doc.title}]] `, from, to));
        view.focus();
        setActiveTrigger(null);
        return;
      }

      if (entry.type === "at-ade") {
        const itemNode = view.state.doc.nodeAt(trig.itemPos);
        const nodeId = itemNode ? getOutlineItemAttrs(itemNode.attrs).nodeId : null;
        view.dispatch(view.state.tr.delete(from, to));
        setActiveTrigger(null);
        const existingNode = nodeId
          ? latestRef.current.activeById.get(asOutlineNodeId(nodeId))
          : undefined;
        if (existingNode) {
          latestRef.current.onDispatchToAde?.(existingNode);
          return;
        }
        if (ensurePersistedNode) {
          void ensurePersistedNode(trig.itemPos, nodeId)
            .then((persisted) => {
              if (persisted) latestRef.current.onDispatchToAde?.(persisted);
            })
            .catch((err) => console.error("[use-outline-triggers] ensurePersistedNode failed:", err));
        }
        return;
      }

      if (entry.type === "blockref") {
        view.dispatch(view.state.tr.insertText(`((${entry.node.id})) `, from, to));
        view.focus();
        setActiveTrigger(null);
        return;
      }

      if (entry.type === "tag") {
        const clean = entry.tag.replace(/^#+/, "").trim();
        if (!clean) return;
        view.dispatch(view.state.tr.insertText(`#${clean} `, from, to));
        view.focus();
        setActiveTrigger(null);
        return;
      }

      executeOutlineSlashCommand({
        cmd: entry.cmd.id,
        view,
        trigger: trig,
        from,
        to,
        latest: latestRef.current,
        hasMirrorHandler,
        ensurePersistedNode,
        onClearTrigger: () => setActiveTrigger(null),
      });
    },
    [ensurePersistedNode, filteredTriggerItems, hasMirrorHandler, latestRef, viewRef],
  );

  useLayoutEffect(() => {
    activeTriggerRef.current = activeTrigger;
    triggerSelectionRef.current = {
      items: filteredTriggerItems,
      index: triggerIndex,
      apply: applyTriggerOption,
    };
  });

  return {
    activeTrigger,
    activeTriggerRef,
    setActiveTrigger,
    triggerIndex,
    setTriggerIndex,
    updateTriggerFromView,
    filteredTriggerItems,
    applyTriggerOption,
    triggerSelectionRef,
  };
}
