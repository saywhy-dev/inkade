import {
  cleanDisplaySnippet,
  todayLocalDateString,
  type AgentBriefingJobRecord,
  type AuditBatchId,
  type BriefingCitation,
  type DocumentSummary,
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
  const cjkRe = /[\u4e00-\u9fff]/;
  if (cjkRe.test(job.name) || cjkRe.test(job.description) || cjkRe.test(job.promptTemplate)) {
    return true;
  }
  if (evidence?.citations.some((c) => cjkRe.test(c.title) || cjkRe.test(c.excerpt))) {
    return true;
  }
  if (evidence?.openTasks.some((t) => cjkRe.test(t.title))) {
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
  // synthesized briefing notes never re-index duplicate tasks into /tasks.
  if (evidence.openTasks.length > 0) {
    const firstCiteIndex = evidence.citations[0]?.index;
    const taskLines = evidence.openTasks.slice(0, 6).map((task) => {
      const docCite = evidence.citations.find((c) => c.docId === task.docId)?.index ?? firstCiteIndex;
      const citeTag = docCite ? ` [${docCite}]` : "";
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
    .map((cite) => `- [${cite.index}] [${cite.title}](inkade://doc/${cite.docId})${cite.url ? ` · ${cite.url}` : ""}`)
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

  const rawLines = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (const line of rawLines) {
    const todoUnchecked = line.match(/^[-*]\s+\[\s\]\s+(.*)$/);
    if (todoUnchecked) {
      ops.push({
        op: "create",
        parentNodeId: rootTempId,
        contentMarkdown: todoUnchecked[1]!.trim(),
        checked: false,
        authorType: "agent",
      });
      continue;
    }
    const todoChecked = line.match(/^[-*]\s+\[[xX]\]\s+(.*)$/);
    if (todoChecked) {
      ops.push({
        op: "create",
        parentNodeId: rootTempId,
        contentMarkdown: todoChecked[1]!.trim(),
        checked: true,
        authorType: "agent",
      });
      continue;
    }
    const bulletMatch = line.match(/^[-*]\s+(.*)$/);
    if (bulletMatch) {
      ops.push({
        op: "create",
        parentNodeId: rootTempId,
        contentMarkdown: bulletMatch[1]!.trim(),
        authorType: "agent",
      });
      continue;
    }
    ops.push({
      op: "create",
      parentNodeId: rootTempId,
      contentMarkdown: line,
      authorType: "agent",
    });
  }

  if (citations.length > 0) {
    const refsSummary = citations
      .slice(0, 8)
      .map((c) => `[${c.index}] [[${c.title}]]`)
      .join(" · ");
    ops.push({
      op: "create",
      parentNodeId: rootTempId,
      contentMarkdown: `Sources (${batchId}): ${refsSummary}`,
      authorType: "agent",
    });
  }

  return ops;
}
