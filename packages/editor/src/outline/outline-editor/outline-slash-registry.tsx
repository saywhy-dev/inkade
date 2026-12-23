import { asOutlineNodeId, collectSubtreeIds } from "@inkade/core/pure";
import type { OutlineNode } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  AlertTriangleIcon,
  CalendarIcon,
  ChatPlusIcon,
  CheckSquareIcon,
  Code2Icon,
  ExportIcon,
  GitBranchIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  InfoCircleIcon,
  LightbulbIcon,
  Link2Icon,
  MinusIcon,
  QuoteIcon,
  RepeatIcon,
  SendIcon,
} from "@inkade/ui/icons";
import { computeMentionDateCandidates } from "../../core/triggers/trigger-date-items.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { findNoteInItem } from "./pm-helpers.ts";
import type { ActiveTrigger, OutlineLatestState, SlashCommandOption } from "./types.ts";

const OUTLINE_SLASH_COMMAND_DEFS = [
  {
    id: "todo",
    labelKey: "outline.slashTodoLabel",
    descriptionKey: "outline.slashTodoDesc",
    keywords: "todo task checkbox 待办 任务 勾选 复选框 db rw gx",
    renderIcon: () => <CheckSquareIcon className="size-3.5" />,
  },
  {
    id: "note",
    labelKey: "outline.slashNoteLabel",
    descriptionKey: "outline.slashNoteDesc",
    keywords: "note subline 备注 附注 副行 注释 bz fz fh zs",
    renderIcon: () => <ChatPlusIcon className="size-3.5" />,
  },
  {
    id: "heading1",
    labelKey: "editor.slashHeading1",
    descriptionKey: "editor.slashHeading1Desc",
    keywords: "h1 heading title 一级标题 大标题 标题 bt yjbt yj",
    renderIcon: () => <Heading1Icon className="size-3.5" />,
    snippet: "# ",
  },
  {
    id: "heading2",
    labelKey: "editor.slashHeading2",
    descriptionKey: "editor.slashHeading2Desc",
    keywords: "h2 heading subheading 二级标题 副标题 标题 bt ejbt fbt ej",
    renderIcon: () => <Heading2Icon className="size-3.5" />,
    snippet: "## ",
  },
  {
    id: "heading3",
    labelKey: "editor.slashHeading3",
    descriptionKey: "editor.slashHeading3Desc",
    keywords: "h3 heading 三级标题 小标题 标题 bt sjbt xbt sj",
    renderIcon: () => <Heading3Icon className="size-3.5" />,
    snippet: "### ",
  },
  {
    id: "quote",
    labelKey: "editor.slashBlockquote",
    descriptionKey: "editor.slashBlockquoteDesc",
    keywords: "quote blockquote 引用 摘录 yy zl",
    renderIcon: () => <QuoteIcon className="size-3.5" />,
    snippet: "> ",
  },
  {
    id: "callout-note",
    labelKey: "editor.slashCalloutNote",
    descriptionKey: "editor.slashCalloutDesc",
    keywords: "callout note info 提示框 提示 信息 tsh tsk ts xx",
    renderIcon: () => <InfoCircleIcon className="size-3.5" />,
    snippet: "> [!NOTE] ",
  },
  {
    id: "callout-tip",
    labelKey: "editor.slashCalloutTip",
    descriptionKey: "editor.slashCalloutDesc",
    keywords: "callout tip 提示框 技巧 建议 提示 tsh tsk jq jy ts",
    renderIcon: () => <LightbulbIcon className="size-3.5" />,
    snippet: "> [!TIP] ",
  },
  {
    id: "callout-warning",
    labelKey: "editor.slashCalloutWarning",
    descriptionKey: "editor.slashCalloutDesc",
    keywords: "callout warn warning 提示框 警告 注意 提醒 tsh tsk jg zy tx",
    renderIcon: () => <AlertTriangleIcon className="size-3.5" />,
    snippet: "> [!WARNING] ",
  },
  {
    id: "code",
    labelKey: "editor.slashCodeBlock",
    descriptionKey: "editor.slashCodeBlockDesc",
    keywords: "code snippet 代码 代码块 dm dmk",
    renderIcon: () => <Code2Icon className="size-3.5" />,
    snippet: "`code`",
  },
  {
    id: "mermaid",
    labelKey: "editor.slashMermaid",
    descriptionKey: "editor.slashMermaidDesc",
    keywords: "mermaid diagram 图表 流程图 时序图 tb lct sxt",
    renderIcon: () => <GitBranchIcon className="size-3.5" />,
    snippet: "[[mermaid]] ",
  },
  {
    id: "divider",
    labelKey: "editor.slashDivider",
    descriptionKey: "editor.slashDividerDesc",
    keywords: "divider hr line 分割线 横线 fgx hx",
    renderIcon: () => <MinusIcon className="size-3.5" />,
    snippet: "---",
  },
  {
    id: "today",
    labelKey: "editor.mentionTodayLabel",
    descriptionKey: "editor.slashTodayDesc",
    keywords: "today date 今天 今日 日期 jt jr rq",
    renderIcon: () => <CalendarIcon className="size-3.5" />,
  },
  {
    id: "tomorrow",
    labelKey: "editor.mentionTomorrowLabel",
    descriptionKey: "editor.slashTomorrowDesc",
    keywords: "tomorrow date 明天 明日 日期 mt mr rq",
    renderIcon: () => <CalendarIcon className="size-3.5" />,
  },
  {
    id: "dispatch",
    labelKey: "outline.slashDispatchLabel",
    descriptionKey: "outline.slashDispatchDesc",
    keywords: "ade agent dispatch 派单 发送 分配 pd fs fp",
    requiresDispatchHandler: true,
    renderIcon: () => <SendIcon className="size-3.5" />,
  },
  {
    id: "promote",
    labelKey: "outline.slashPromoteLabel",
    descriptionKey: "outline.slashPromoteDesc",
    keywords: "promote article 升格 转为文章 提取 长文 sg zwwz tq cw",
    requiresPromoteHandler: true,
    renderIcon: () => <ExportIcon className="size-3.5" />,
  },
  {
    id: "link",
    labelKey: "outline.slashLinkLabel",
    descriptionKey: "outline.slashLinkDesc",
    keywords: "link wikilink 链接 双链 文档引用 lj sl wdyy",
    renderIcon: () => <Link2Icon className="size-3.5" />,
  },
  {
    id: "blockref",
    labelKey: "outline.slashBlockRefLabel",
    descriptionKey: "outline.slashBlockRefDesc",
    keywords: "blockref embed 块引用 嵌入 引用 kyy qr yy",
    renderIcon: () => <RepeatIcon className="size-3.5" />,
  },
  {
    id: "mirror",
    labelKey: "mirrorNode.slashMirrorLabel",
    descriptionKey: "mirrorNode.slashMirrorDesc",
    keywords: "mirror 镜像 同步 副本 jx tb fb",
    requiresMirrorHandler: true,
    renderIcon: () => <RepeatIcon className="size-3.5 text-info-text" />,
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
  options?: {
    readonly hasMirrorHandler?: boolean | undefined;
    readonly hasDispatchHandler?: boolean | undefined;
    readonly hasPromoteHandler?: boolean | undefined;
  },
): readonly SlashCommandOption[] {
  const hasMirror = Boolean(options?.hasMirrorHandler);
  const hasDispatch = Boolean(options?.hasDispatchHandler);
  const hasPromote = Boolean(options?.hasPromoteHandler);
  return OUTLINE_SLASH_COMMAND_DEFS.filter((def) => {
    if ("requiresMirrorHandler" in def && def.requiresMirrorHandler && !hasMirror) return false;
    if ("requiresDispatchHandler" in def && def.requiresDispatchHandler && !hasDispatch) return false;
    if ("requiresPromoteHandler" in def && def.requiresPromoteHandler && !hasPromote) return false;
    return true;
  }).map((def) => ({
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
  readonly ensurePersistedNode?:
    | ((itemPos: number, knownNodeId?: string | null) => Promise<OutlineNode | null>)
    | undefined;
  readonly onClearTrigger: () => void;
}): void {
  const { cmd, view, trigger, from, to, latest, hasMirrorHandler, ensurePersistedNode, onClearTrigger } = params;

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

  const runNodeAction = (node: OutlineNode): void => {
    if (cmd === "dispatch") {
      latest.onDispatchToAde?.(node);
    } else if (cmd === "promote") {
      const subtreeIds = new Set(collectSubtreeIds(latest.activeNodes, node.id, { activeOnly: true }));
      const subtree = latest.activeNodes.filter((n) => subtreeIds.has(n.id));
      latest.onPromoteToArticle?.(node, subtree);
    }
  };

  const existingNode = itemAttrs?.nodeId
    ? latest.activeById.get(asOutlineNodeId(itemAttrs.nodeId))
    : undefined;
  if (existingNode) {
    runNodeAction(existingNode);
    return;
  }
  if ((cmd === "dispatch" || cmd === "promote") && ensurePersistedNode) {
    void ensurePersistedNode(trigger.itemPos, itemAttrs?.nodeId ?? null)
      .then((persisted) => {
        if (persisted) runNodeAction(persisted);
      })
      .catch((err) => console.error("[outline-slash-registry] ensurePersistedNode failed:", err));
  }
}
