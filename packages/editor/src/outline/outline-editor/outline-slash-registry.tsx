import { asOutlineNodeId, collectSubtreeIds } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ChatSquarePlusIcon } from "@solar-icons/react/linear/chat-square-plus";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { ExportIcon } from "@solar-icons/react/linear/export";
import { GitBranchIcon } from "@solar-icons/react/linear/git-branch";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { LightbulbIcon } from "@solar-icons/react/linear/lightbulb";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { MinusIcon } from "@solar-icons/react/linear/minus";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import { Heading1Icon, Heading2Icon, Heading3Icon } from "@inkade/ui/icons";
import { computeMentionDateCandidates } from "../../article/markdown-utils.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { findNoteInItem } from "./pm-helpers.ts";
import type { ActiveTrigger, OutlineLatestState, SlashCommandOption } from "./types.ts";

export const OUTLINE_SLASH_COMMAND_DEFS = [
  {
    id: "todo",
    labelKey: "outline.slashTodoLabel",
    descriptionKey: "outline.slashTodoDesc",
    keywords: "todo task checkbox 待办",
    renderIcon: () => <CheckSquareIcon className="size-3.5" />,
  },
  {
    id: "note",
    labelKey: "outline.slashNoteLabel",
    descriptionKey: "outline.slashNoteDesc",
    keywords: "note subline 备注",
    renderIcon: () => <ChatSquarePlusIcon className="size-3.5" />,
  },
  {
    id: "heading1",
    labelKey: "editor.slashHeading1",
    descriptionKey: "editor.slashHeading1Desc",
    keywords: "h1 heading title 标题",
    renderIcon: () => <Heading1Icon className="size-3.5" />,
    snippet: "# ",
  },
  {
    id: "heading2",
    labelKey: "editor.slashHeading2",
    descriptionKey: "editor.slashHeading2Desc",
    keywords: "h2 heading subheading 标题",
    renderIcon: () => <Heading2Icon className="size-3.5" />,
    snippet: "## ",
  },
  {
    id: "heading3",
    labelKey: "editor.slashHeading3",
    descriptionKey: "editor.slashHeading3Desc",
    keywords: "h3 heading 小标题",
    renderIcon: () => <Heading3Icon className="size-3.5" />,
    snippet: "### ",
  },
  {
    id: "quote",
    labelKey: "editor.slashBlockquote",
    descriptionKey: "editor.slashBlockquoteDesc",
    keywords: "quote blockquote 引用",
    renderIcon: () => <QuoteIcon className="size-3.5" />,
    snippet: "> ",
  },
  {
    id: "callout-note",
    labelKey: "editor.slashCalloutNote",
    descriptionKey: "editor.slashCalloutDesc",
    keywords: "callout note info 提示",
    renderIcon: () => <InfoCircleIcon className="size-3.5" />,
    snippet: "> [!NOTE] ",
  },
  {
    id: "callout-tip",
    labelKey: "editor.slashCalloutTip",
    descriptionKey: "editor.slashCalloutDesc",
    keywords: "callout tip 技巧",
    renderIcon: () => <LightbulbIcon className="size-3.5" />,
    snippet: "> [!TIP] ",
  },
  {
    id: "callout-warning",
    labelKey: "editor.slashCalloutWarning",
    descriptionKey: "editor.slashCalloutDesc",
    keywords: "callout warn warning 警告",
    renderIcon: () => <DangerTriangleIcon className="size-3.5" />,
    snippet: "> [!WARNING] ",
  },
  {
    id: "code",
    labelKey: "editor.slashCodeBlock",
    descriptionKey: "editor.slashCodeBlockDesc",
    keywords: "code snippet 代码",
    renderIcon: () => <Code2Icon className="size-3.5" />,
    snippet: "`code`",
  },
  {
    id: "mermaid",
    labelKey: "editor.slashMermaid",
    descriptionKey: "editor.slashMermaidDesc",
    keywords: "mermaid diagram 图表",
    renderIcon: () => <GitBranchIcon className="size-3.5" />,
    snippet: "[[mermaid]] ",
  },
  {
    id: "divider",
    labelKey: "editor.slashDivider",
    descriptionKey: "editor.slashDividerDesc",
    keywords: "divider hr line 分割线",
    renderIcon: () => <MinusIcon className="size-3.5" />,
    snippet: "---",
  },
  {
    id: "today",
    labelKey: "editor.mentionTodayLabel",
    descriptionKey: "editor.slashTodayDesc",
    keywords: "today date 今天 日期",
    renderIcon: () => <CalendarIcon className="size-3.5" />,
  },
  {
    id: "tomorrow",
    labelKey: "editor.mentionTomorrowLabel",
    descriptionKey: "editor.slashTomorrowDesc",
    keywords: "tomorrow date 明天 日期",
    renderIcon: () => <CalendarIcon className="size-3.5" />,
  },
  {
    id: "dispatch",
    labelKey: "outline.slashDispatchLabel",
    descriptionKey: "outline.slashDispatchDesc",
    keywords: "ade agent dispatch 派单",
    renderIcon: () => <PlaneIcon className="size-3.5" />,
  },
  {
    id: "promote",
    labelKey: "outline.slashPromoteLabel",
    descriptionKey: "outline.slashPromoteDesc",
    keywords: "promote article 转为文章",
    renderIcon: () => <ExportIcon className="size-3.5" />,
  },
  {
    id: "link",
    labelKey: "outline.slashLinkLabel",
    descriptionKey: "outline.slashLinkDesc",
    keywords: "link wikilink 双链",
    renderIcon: () => <LinkMinimalistic2Icon className="size-3.5" />,
  },
  {
    id: "blockref",
    labelKey: "outline.slashBlockRefLabel",
    descriptionKey: "outline.slashBlockRefDesc",
    keywords: "blockref embed 块引用",
    renderIcon: () => <RepeatIcon className="size-3.5" />,
  },
  {
    id: "mirror",
    labelKey: "mirrorNode.slashMirrorLabel",
    descriptionKey: "mirrorNode.slashMirrorDesc",
    keywords: "mirror 镜像 同步",
    requiresMirrorHandler: true,
    renderIcon: () => <RepeatIcon className="size-3.5 text-teal-600 dark:text-teal-400" />,
  },
] as const;

export type SlashCommandId = (typeof OUTLINE_SLASH_COMMAND_DEFS)[number]["id"];

const SLASH_SNIPPET_BY_ID: Partial<Record<SlashCommandId, string>> = Object.fromEntries(
  OUTLINE_SLASH_COMMAND_DEFS.flatMap((def) =>
    "snippet" in def ? [[def.id, def.snippet]] : [],
  ),
);

export function buildOutlineSlashCommands(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  options?: { readonly hasMirrorHandler?: boolean | undefined },
): readonly SlashCommandOption[] {
  const hasMirror = Boolean(options?.hasMirrorHandler);
  return OUTLINE_SLASH_COMMAND_DEFS.filter(
    (def) => !("requiresMirrorHandler" in def && def.requiresMirrorHandler) || hasMirror,
  ).map((def) => ({
    id: def.id,
    label: t(def.labelKey),
    description: t(def.descriptionKey),
    keywords: def.keywords,
    icon: def.renderIcon(),
  }));
}

export function executeOutlineSlashCommand(params: {
  readonly cmd: SlashCommandId;
  readonly view: EditorView;
  readonly trigger: ActiveTrigger;
  readonly from: number;
  readonly to: number;
  readonly latest: OutlineLatestState;
  readonly hasMirrorHandler: boolean;
  readonly onClearTrigger: () => void;
}): void {
  const { cmd, view, trigger, from, to, latest, hasMirrorHandler, onClearTrigger } = params;

  if (cmd === "link" || cmd === "blockref") {
    view.dispatch(view.state.tr.insertText(cmd === "link" ? "[[" : "((", from, to));
    view.focus();
    return;
  }

  if (cmd === "today" || cmd === "tomorrow") {
    const targetDateId = cmd === "today" ? "date-today" : "date-tomorrow";
    const picked = computeMentionDateCandidates().find((c) => c.id === targetDateId);
    if (picked) {
      view.dispatch(view.state.tr.insertText(`[[${picked.isoDate}]] `, from, to));
      view.focus();
      onClearTrigger();
      return;
    }
  }

  const snippet = SLASH_SNIPPET_BY_ID[cmd];
  if (snippet !== undefined) {
    view.dispatch(view.state.tr.insertText(snippet, from, to));
    view.focus();
    onClearTrigger();
    return;
  }

  const itemNode = view.state.doc.nodeAt(trigger.itemPos);
  const itemAttrs = itemNode ? getOutlineItemAttrs(itemNode.attrs) : null;
  let tr = view.state.tr.delete(from, to);

  if (cmd === "todo" && itemNode && itemAttrs) {
    tr = tr.setNodeMarkup(trigger.itemPos, undefined, {
      ...itemNode.attrs,
      checked: itemAttrs.checked === null ? false : null,
    });
    view.dispatch(tr);
    view.focus();
    onClearTrigger();
    return;
  }

  if (cmd === "note" && itemNode) {
    const mappedPos = tr.mapping.map(trigger.itemPos);
    const mappedItem = tr.doc.nodeAt(mappedPos);
    if (mappedItem) {
      const existingNote = findNoteInItem(mappedItem, mappedPos);
      if (existingNote) {
        tr = tr.setSelection(
          TextSelection.create(tr.doc, existingNote.pos + 1 + existingNote.node.content.size),
        );
      } else {
        const paraEnd = mappedPos + 1 + mappedItem.child(0).nodeSize;
        const noteNode = outlineSchema.nodes["outlineNote"].create();
        tr = tr.insert(paraEnd, noteNode);
        tr = tr.setSelection(TextSelection.create(tr.doc, paraEnd + 1));
      }
    }
    view.dispatch(tr);
    view.focus();
    onClearTrigger();
    return;
  }

  view.dispatch(tr);
  onClearTrigger();

  if (cmd === "mirror") {
    if (hasMirrorHandler) {
      latest.onOpenMirrorPull?.({
        itemPos: trigger.itemPos,
        nodeId: itemAttrs?.nodeId ?? null,
      });
    }
    return;
  }

  if (!itemAttrs?.nodeId) return;
  const node = latest.activeById.get(asOutlineNodeId(itemAttrs.nodeId));
  if (!node) return;
  if (cmd === "dispatch") {
    latest.onDispatchToAde?.(node);
  } else if (cmd === "promote") {
    const subtreeIds = new Set(collectSubtreeIds(latest.activeNodes, node.id, { activeOnly: true }));
    const subtree = latest.activeNodes.filter((n) => subtreeIds.has(n.id));
    latest.onPromoteToArticle?.(node, subtree);
  }
}
