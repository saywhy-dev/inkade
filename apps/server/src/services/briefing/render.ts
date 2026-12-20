import {
  cleanDisplaySnippet,
  containsCjk,
  CORE_ENTITY_TYPES,
  parseIndentedMarkdownToOutlineEntries,
  todayLocalDateString,
  type AgentBriefingJobRecord,
  type AuditBatchId,
  type BriefingCitation,
  type DocumentSummary,
  type ParsedMarkdownOutlineEntry,
} from "@inkade/core";
import type { GatheredBriefingEvidence } from "./types.ts";

export function extractClipSourceMeta(doc: DocumentSummary): {
  readonly isRss: boolean;
  readonly feedId: string | null;
} {
  const meta = doc.sourceMeta;
  const feedId =
    meta && typeof meta.feedId === "string"
      ? meta.feedId
      : meta && typeof meta.rssFeedId === "string"
        ? meta.rssFeedId
        : null;
  const isRss = Boolean(feedId) || doc.tags.some((t) => t.toLowerCase() === "rss");
  return { isRss, feedId };
}

export function renderTemplateTokens(template: string, job: AgentBriefingJobRecord): string {
  const dateStr = todayLocalDateString();
  return template
    .replaceAll("{{date}}", dateStr)
    .replaceAll("{{jobName}}", job.name);
}

export function isChineseBriefingContext(
  job: Pick<AgentBriefingJobRecord, "name" | "description" | "promptTemplate">,
  evidence?: Pick<GatheredBriefingEvidence, "citations" | "openTasks">,
): boolean {
  if (containsCjk(job.name) || containsCjk(job.description) || containsCjk(job.promptTemplate)) {
    return true;
  }
  if (evidence?.citations.some((c) => containsCjk(c.title) || containsCjk(c.excerpt))) {
    return true;
  }
  if (evidence?.openTasks.some((t) => containsCjk(t.title))) {
    return true;
  }
  return false;
}

export function buildOfflineBriefingMarkdown(
  job: AgentBriefingJobRecord,
  evidence: GatheredBriefingEvidence,
): string {
  const isZh = isChineseBriefingContext(job, evidence);
  const dateStr = todayLocalDateString();
  const sections: string[] = [];

  sections.push(
    isZh
      ? `**${job.name}**（${dateStr}）自动简报 · 基于本地授权知识库检索生成。`
      : `Automated synthesis for **${job.name}** (${dateStr}) — generated in grounded local-RAG mode.`,
  );

  if (evidence.citations.length === 0) {
    sections.push(
      isZh
        ? "当前授权范围内未匹配到符合条件的近期剪藏、RSS 订阅、Context Pack 或待办事项。"
        : "No matching clips, RSS items, context pack notes, or open tasks were found inside your authorized scope for this run.",
    );
  } else {
    const sourceLines = evidence.citations.map((cite) => {
      const urlSuffix = cite.url ? ` (${cite.url})` : "";
      const cleanExcerpt = cleanDisplaySnippet(cite.excerpt, {
        title: cite.title,
        maxLength: 180,
      });
      const bodyPart = cleanExcerpt ? `${isZh ? "：" : ": "}${cleanExcerpt}` : "";
      return `- [${cite.index}] **${cite.title}**${urlSuffix}${bodyPart}`;
    });
    sections.push(
      `${isZh ? "### 核心摘录与来源" : "### Highlights & Sources"}\n${sourceLines.join("\n")}`,
    );
  }

  // Render referenced open tasks as read-only bullets (never `- [ ]` checkboxes) so
  // synthesized briefing notes never duplicate task records.
  if (evidence.openTasks.length > 0) {
    const firstCiteIndex = evidence.citations[0]?.index;
    const taskLines = evidence.openTasks.slice(0, 6).map((task) => {
      const matchedCite = evidence.citations.find(
        (c) =>
          (c.entityType === CORE_ENTITY_TYPES.byKey.Task && c.entityId === task.taskId) ||
          (task.docId !== undefined && c.docId === task.docId),
      );
      const citeIndex = matchedCite?.index ?? firstCiteIndex;
      const citeTag = citeIndex ? ` [${citeIndex}]` : "";
      const dueTag = task.dueDate
        ? isZh
          ? `（截止 ${task.dueDate}）`
          : ` (due ${task.dueDate})`
        : task.scheduledDate
          ? isZh
            ? `（排期 ${task.scheduledDate}）`
            : ` (${task.scheduledDate})`
          : "";
      const prefix = isZh ? "**待办**：" : "**Task**: ";
      return `- ${prefix}${task.title}${dueTag}${citeTag}`;
    });
    sections.push(
      `${isZh ? "### 关注待办" : "### Open Tasks Watchlist"}\n${taskLines.join("\n")}`,
    );
  }

  return sections.join("\n\n");
}

export function appendReferencesFooter(
  markdownBody: string,
  citations: readonly BriefingCitation[],
  isZh = false,
): string {
  if (citations.length === 0) return markdownBody.trim();
  const refs = citations
    .map((cite) => {
      const targetHref =
        cite.entityType === CORE_ENTITY_TYPES.byKey.Task
          ? `inkade://task/${cite.entityId ?? ""}`
          : cite.entityType === CORE_ENTITY_TYPES.byKey.Project
            ? `inkade://project/${cite.entityId ?? ""}`
            : `inkade://doc/${cite.docId ?? cite.entityId ?? ""}`;
      return `- [${cite.index}] [${cite.title}](${targetHref})${cite.url ? ` · ${cite.url}` : ""}`;
    })
    .join("\n");
  if (/^##\s+(Citations|References|参考引用|引用来源)/m.test(markdownBody)) {
    return markdownBody.trim();
  }
  const heading = isZh ? "## 参考引用" : "## Citations";
  return `${markdownBody.trim()}\n\n${heading}\n${refs}`;
}

export function parseMarkdownLinesToOutlineNodes(
  sectionHeading: string,
  markdown: string,
  batchId: AuditBatchId,
  citations: readonly BriefingCitation[],
): Array<{
  readonly op: "create";
  readonly tempId?: string | undefined;
  readonly parentNodeId: string | null;
  readonly contentMarkdown: string;
  readonly checked?: boolean | null | undefined;
  readonly authorType: "agent";
}> {
  const ops: Array<{
    readonly op: "create";
    readonly tempId?: string | undefined;
    readonly parentNodeId: string | null;
    readonly contentMarkdown: string;
    readonly checked?: boolean | null | undefined;
    readonly authorType: "agent";
  }> = [];

  const rootTempId = "brf_sec_root";
  const normalizedHeading = sectionHeading.trim().startsWith("#")
    ? sectionHeading.trim()
    : `## ${sectionHeading.trim()}`;

  ops.push({
    op: "create",
    tempId: rootTempId,
    parentNodeId: null,
    contentMarkdown: normalizedHeading,
    authorType: "agent",
  });

  const appendFlatEntries = (entries: readonly ParsedMarkdownOutlineEntry[]): void => {
    for (const entry of entries) {
      ops.push({
        op: "create",
        parentNodeId: rootTempId,
        contentMarkdown: entry.contentMarkdown,
        ...(entry.checked !== null ? { checked: entry.checked } : {}),
        authorType: "agent",
      });
      if (entry.children.length > 0) {
        appendFlatEntries(entry.children);
      }
    }
  };
  appendFlatEntries(parseIndentedMarkdownToOutlineEntries(markdown));

  if (ops.length === 1) {
    ops.push({
      op: "create",
      parentNodeId: rootTempId,
      contentMarkdown: markdown.trim() || "No updates for this briefing window.",
      authorType: "agent",
    });
  }
  void batchId;
  void citations;
  return ops;
}
