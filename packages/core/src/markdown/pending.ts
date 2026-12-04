import type { Nodes } from "mdast";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  chooseFenceMarker,
  parseAst,
  parseKeyValueLinesFallback,
  readFenceField,
  slugifyTitle,
} from "./ast.ts";

export const INKADE_PENDING_FENCE_LANG = "inkade-pending";

export const INKADE_PENDING_STATUSES = ["generating", "queued", "error"] as const;
export type InkadePendingStatus = (typeof INKADE_PENDING_STATUSES)[number];

export interface InkadePendingPayload {
  readonly id: string;
  readonly label: string;
  readonly bindingId?: string | undefined;
  readonly status: InkadePendingStatus;
}

export interface InkadePendingBlock extends InkadePendingPayload {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly rawFence: string;
}

export interface ScaffoldSectionSpec {
  readonly heading: string;
  readonly level?: number | undefined;
  readonly pendingId?: string | undefined;
  readonly pendingLabel?: string | undefined;
  readonly initialMarkdown?: string | undefined;
}

export interface BuildScaffoldMarkdownInput {
  readonly title?: string | undefined;
  readonly introMarkdown?: string | undefined;
  readonly sections: readonly ScaffoldSectionSpec[];
  readonly bindingId?: string | undefined;
  readonly status?: InkadePendingStatus | undefined;
}

export type ReplacePendingBlockResult =
  | { readonly ok: true; readonly markdown: string }
  | { readonly ok: false; readonly reason: "PENDING_BLOCK_NOT_FOUND" };

function normalizePendingStatus(raw: unknown): InkadePendingStatus {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (normalized === "queued" || normalized === "error" || normalized === "generating") {
    return normalized;
  }
  return "generating";
}

/**
 * Parses the YAML/key-value body inside an ```inkade-pending fenced block.
 */
export function parseInkadePendingPayload(rawBody: string): InkadePendingPayload {
  const safeBody = typeof rawBody === "string" ? rawBody : "";
  let parsedRecord: Record<string, unknown> | null = null;
  if (safeBody.trim()) {
    try {
      const yamlValue: unknown = parseYaml(safeBody);
      if (yamlValue && typeof yamlValue === "object" && !Array.isArray(yamlValue)) {
        parsedRecord = yamlValue as Record<string, unknown>;
      }
    } catch {
      parsedRecord = null;
    }
    if (!parsedRecord) {
      parsedRecord = parseKeyValueLinesFallback(safeBody);
    }
  }
  const record = parsedRecord ?? {};
  const id = readFenceField(record, "id");
  const label = readFenceField(record, "label");
  const bindingId = readFenceField(record, "bindingId");
  const status = normalizePendingStatus(record.status);
  return {
    id,
    label,
    ...(bindingId ? { bindingId } : {}),
    status,
  };
}

/**
 * Serializes an `InkadePendingPayload` into canonical YAML for ```inkade-pending blocks.
 */
export function serializeInkadePendingPayload(payload: {
  readonly id: string;
  readonly label?: string | undefined;
  readonly bindingId?: string | undefined;
  readonly status?: InkadePendingStatus | undefined;
}): string {
  const obj: Record<string, string> = {
    id: payload.id.trim(),
    label: (payload.label ?? "").trim(),
  };
  const bindingId = payload.bindingId?.trim();
  if (bindingId) {
    obj.bindingId = bindingId;
  }
  obj.status = normalizePendingStatus(payload.status);
  return stringifyYaml(obj, { lineWidth: 0 }).trimEnd();
}

/**
 * Extracts all valid ```inkade-pending fenced code blocks via the remark AST,
 * ignoring any fake fences nested inside ordinary code blocks.
 */
export function extractPendingBlocks(markdown: string): readonly InkadePendingBlock[] {
  if (typeof markdown !== "string" || !markdown.includes(INKADE_PENDING_FENCE_LANG)) {
    return [];
  }
  const tree = parseAst(markdown);
  const blocks: InkadePendingBlock[] = [];

  function walk(node: Nodes): void {
    if (node.type === "code") {
      if ((node.lang ?? "").trim().toLowerCase() === INKADE_PENDING_FENCE_LANG) {
        const startOffset = node.position?.start.offset;
        const endOffset = node.position?.end.offset;
        if (startOffset !== undefined && endOffset !== undefined) {
          const payload = parseInkadePendingPayload(node.value ?? "");
          if (payload.id) {
            blocks.push({
              ...payload,
              startOffset,
              endOffset,
              rawFence: markdown.slice(startOffset, endOffset),
            });
          }
        }
      }
      return;
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(tree);
  return blocks;
}

/**
 * Builds canonical Markdown with headings and ```inkade-pending placeholder blocks
 * for progressive skeleton authoring.
 */
export function buildScaffoldMarkdown(input: BuildScaffoldMarkdownInput): string {
  const parts: string[] = [];
  const title = input.title?.trim();
  if (title) {
    parts.push(`# ${title}`);
  }
  const intro = input.introMarkdown?.trim();
  if (intro) {
    parts.push(intro);
  }

  const usedIds = new Set<string>();
  for (const section of input.sections) {
    const explicitId = section.pendingId?.trim();
    if (explicitId) {
      usedIds.add(explicitId);
    }
  }

  input.sections.forEach((section, index) => {
    const rawLevel = section.level ?? 2;
    const level = Math.min(6, Math.max(1, Number.isFinite(rawLevel) ? Math.trunc(rawLevel) : 2));
    const headingText = section.heading.trim();
    const sectionParts: string[] = [`${"#".repeat(level)} ${headingText}`];

    const initial = section.initialMarkdown?.trim() ?? "";
    if (initial) {
      sectionParts.push(initial);
    }

    const explicitId = section.pendingId?.trim();
    const explicitLabel = section.pendingLabel?.trim();
    const shouldEmitPending = !initial || Boolean(explicitId || explicitLabel);

    if (shouldEmitPending) {
      let pendingId = explicitId ?? "";
      if (!pendingId) {
        const slugBase = slugifyTitle(headingText).replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
        const candidateBase = `sec_${slugBase || String(index + 1)}`;
        pendingId = candidateBase;
        let suffix = 2;
        while (usedIds.has(pendingId)) {
          pendingId = `${candidateBase}_${suffix}`;
          suffix += 1;
        }
        usedIds.add(pendingId);
      }

      const label = explicitLabel || headingText;
      const body = serializeInkadePendingPayload({
        id: pendingId,
        label,
        bindingId: input.bindingId,
        status: input.status ?? "generating",
      });
      const fence = chooseFenceMarker(body);
      sectionParts.push(`${fence}${INKADE_PENDING_FENCE_LANG}\n${body}\n${fence}`);
    }

    parts.push(sectionParts.join("\n\n"));
  });

  if (parts.length === 0) {
    return "";
  }
  return `${parts.join("\n\n")}\n`;
}

/**
 * Replaces the ```inkade-pending block matching `pendingId` with `replacementMarkdown`
 * using AST byte offsets. Returns `PENDING_BLOCK_NOT_FOUND` if a human has already
 * removed or converted the placeholder block.
 */
export function replacePendingBlock(
  markdown: string,
  pendingId: string,
  replacementMarkdown: string,
): ReplacePendingBlockResult {
  const normalizedId = typeof pendingId === "string" ? pendingId.trim() : "";
  if (!normalizedId) {
    return { ok: false, reason: "PENDING_BLOCK_NOT_FOUND" };
  }
  const blocks = extractPendingBlocks(markdown);
  const target = blocks.find((block) => block.id === normalizedId);
  if (!target) {
    return { ok: false, reason: "PENDING_BLOCK_NOT_FOUND" };
  }

  const before = markdown.slice(0, target.startOffset);
  const after = markdown.slice(target.endOffset);
  const incoming = replacementMarkdown.trim();

  if (!incoming) {
    const cleanBefore = before.replace(/[ \t]+$/, "").replace(/\n+$/, "");
    const cleanAfter = after.replace(/^\n+/, "");
    if (!cleanBefore && !cleanAfter) {
      return { ok: true, markdown: "" };
    }
    if (!cleanBefore) {
      return { ok: true, markdown: cleanAfter };
    }
    if (!cleanAfter) {
      return { ok: true, markdown: markdown.endsWith("\n") ? `${cleanBefore}\n` : cleanBefore };
    }
    return { ok: true, markdown: `${cleanBefore}\n\n${cleanAfter}` };
  }

  return {
    ok: true,
    markdown: `${before}${incoming}${after}`,
  };
}
