import type { SyncMutationOp } from "@inkade/core";
import type { SupplementalEscapeDraft } from "@inkade/sdk";
import { saveBlob } from "@inkade/ui";
import { listAllPendingNewDocOfflineQueueItems } from "../features/shell/new-doc-offline-queue.ts";
import { readStorageJson, readStorageRaw } from "./storage.ts";
import type {
  DeadLetterRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
} from "@inkade/sync-engine";
import { strToU8, zipSync } from "fflate";
import { CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core";

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64ToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/[\r\n\s]/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  let padding = 0;
  if (clean.endsWith("==")) {
    padding = 2;
  } else if (clean.endsWith("=")) {
    padding = 1;
  }
  const outputLen = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  const out = new Uint8Array(outputLen);
  let offset = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i] ?? "A"));
    const c1 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 1] ?? "A"));
    const c2 =
      clean[i + 2] === "=" ? 0 : Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 2] ?? "A"));
    const c3 =
      clean[i + 3] === "=" ? 0 : Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 3] ?? "A"));
    if (offset < outputLen) {
      out[offset] = (c0 << 2) | (c1 >> 4);
      offset += 1;
    }
    if (offset < outputLen) {
      out[offset] = ((c1 & 0x0f) << 4) | (c2 >> 2);
      offset += 1;
    }
    if (offset < outputLen) {
      out[offset] = ((c2 & 0x03) << 6) | c3;
      offset += 1;
    }
  }
  return out;
}

function sanitizeZipSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\.\.+/g, "_");
  return cleaned.length > 0 ? cleaned : fallback;
}

function assignUniqueZipPath(
  files: Record<string, Uint8Array>,
  basePathWithoutExt: string,
  ext: string,
): string {
  const candidate = `${basePathWithoutExt}${ext}`;
  if (!(candidate in files)) {
    return candidate;
  }
  let suffix = 2;
  while (`${basePathWithoutExt}-${suffix}${ext}` in files) {
    suffix += 1;
  }
  return `${basePathWithoutExt}-${suffix}${ext}`;
}

const EMERGENCY_ARTICLE_DRAFT_PREFIX = "inkade:doc-emergency-draft:v1:";
const EMERGENCY_OUTLINE_OPS_PREFIX = "inkade:outline-emergency-ops:v1:";

function extractScopedStorageDocId(key: string, prefix: string): string {
  const rest = key.slice(prefix.length);
  const scopeSeparator = rest.lastIndexOf(":");
  return scopeSeparator >= 0 ? rest.slice(scopeSeparator + 1) : rest;
}

function formatOutlineEmergencyOpsDraft(
  docId: string,
  operations: readonly unknown[],
  updatedAt: string,
): SupplementalEscapeDraft {
  const summaryLines = operations.map((entry, idx) => {
    const opName =
      entry && typeof entry === "object" && typeof (entry as { op?: unknown }).op === "string"
        ? (entry as { op: string }).op
        : "unknown";
    return `- #${idx + 1} \`${opName}\``;
  });
  return {
    id: `outline-ops:${docId}`,
    title: `Outline emergency ops (${docId})`,
    contentMarkdown: [
      `Pending outline operations: ${operations.length}`,
      "",
      ...summaryLines,
      "",
      "```json",
      JSON.stringify(operations, null, 2),
      "```",
    ].join("\n"),
    updatedAt,
  };
}

function readSupplementalDraftForStorageKey(
  storage: Storage,
  key: string,
  seen: Set<string>,
): SupplementalEscapeDraft | null {
  if (key.startsWith("inkade:new-doc-draft:v1:")) {
    if (readStorageRaw(storage, key) === null) return null;
    const parsed = readStorageJson<Record<string, unknown>>(storage, key);
    if (!parsed || typeof parsed !== "object") return null;
    const draftKey = key.slice(key.lastIndexOf(":") + 1);
    if (seen.has(`queue:${draftKey}`)) return null;
    const title = typeof parsed.title === "string" ? parsed.title : draftKey;
    const md = typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "";
    if (!title.trim() && !md.trim()) return null;
    return {
      id: `draft:${draftKey}`,
      title,
      contentMarkdown: md,
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  }
  if (key.startsWith(EMERGENCY_OUTLINE_OPS_PREFIX)) {
    if (seen.has(`outline-ops:${key}`)) return null;
    const parsed = readStorageJson<Record<string, unknown>>(storage, key);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.operations)) return null;
    if (parsed.operations.length === 0) return null;
    const docId = extractScopedStorageDocId(key, EMERGENCY_OUTLINE_OPS_PREFIX);
    if (!docId) return null;
    seen.add(`outline-ops:${key}`);
    return formatOutlineEmergencyOpsDraft(
      docId,
      parsed.operations,
      typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    );
  }
  if (!key.startsWith(EMERGENCY_ARTICLE_DRAFT_PREFIX)) return null;
  if (seen.has(`draft:${key}`)) return null;
  const parsed = readStorageJson<Record<string, unknown>>(storage, key);
  if (!parsed || typeof parsed !== "object") return null;
  const contentMarkdown =
    typeof parsed.contentMarkdown === "string" ? parsed.contentMarkdown : "";
  if (!contentMarkdown.trim()) return null;
  const docId = extractScopedStorageDocId(key, EMERGENCY_ARTICLE_DRAFT_PREFIX);
  if (!docId) return null;
  seen.add(`draft:${key}`);
  return {
    id: `draft:${docId}`,
    title:
      typeof parsed.title === "string" && parsed.title.trim().length > 0
        ? parsed.title
        : docId,
    contentMarkdown,
    updatedAt:
      typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
  };
}

/**
 * Collects app-layer local drafts (new-doc offline queue/drafts, DraftSafetyController emergency
 * article snapshots, and outline emergency op snapshots) so escape archives merge them with pure
 * outbox rows.
 */
export function exportSupplementalEscapeDrafts(): SupplementalEscapeDraft[] {
  if (typeof window === "undefined") return [];
  const drafts: SupplementalEscapeDraft[] = [];
  const seen = new Set<string>();
  for (const entry of listAllPendingNewDocOfflineQueueItems()) {
    seen.add(`queue:${entry.draftKey}`);
    drafts.push({
      id: `queue:${entry.draftKey}`,
      title: entry.item.input.title ?? entry.draftKey,
      contentMarkdown: entry.item.input.contentMarkdown ?? "",
      updatedAt: entry.item.queuedAt,
    });
  }
  try {
    const storage = window.localStorage;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key) continue;
      const draft = readSupplementalDraftForStorageKey(storage, key, seen);
      if (draft) drafts.push(draft);
    }
  } catch (error) {
    console.warn("[web-session-lifecycle] failed reading supplemental drafts", error);
  }
  return drafts;
}

type DraftSourceRecord =
  | { readonly source: "outbox"; readonly record: OutboxMutationRecord }
  | { readonly source: "dead_letter"; readonly record: DeadLetterRecord };

function isDocumentDraftOp(
  op: SyncMutationOp,
): op is
  | Extract<SyncMutationOp, { readonly op: "object.upsert"; readonly entityType: "document" }>
  | Extract<SyncMutationOp, { readonly op: "prose.patch" }> {
  return (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) || op.op === SYNC_OP_NAMES.byKey.ProsePatch;
}

function describeEscapeMutationSummary(op: SyncMutationOp): {
  readonly opLabel: string;
  readonly targetLabel: string;
} {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert || op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    return { opLabel: `${op.op}:${op.entityType}`, targetLabel: op.entityId };
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    return { opLabel: `${op.transition}:${op.entityType}`, targetLabel: op.entityId };
  }
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    return { opLabel: `${op.relation}.${op.action}`, targetLabel: op.entityId };
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    return { opLabel: op.op, targetLabel: op.documentId };
  }
  return { opLabel: op.op, targetLabel: op.entityId };
}

function collectDraftEntries(bundle: OutboxEscapeBundle): DraftSourceRecord[] {
  const items: DraftSourceRecord[] = [];
  for (const record of bundle.mutations) {
    if (isDocumentDraftOp(record.op)) {
      items.push({ source: "outbox", record });
    }
  }
  for (const record of bundle.deadLetters) {
    if (isDocumentDraftOp(record.op)) {
      items.push({ source: "dead_letter", record });
    }
  }
  return items;
}

function formatDraftMarkdownFile(item: DraftSourceRecord): {
  readonly entityId: string;
  readonly clientSeq: number;
  readonly markdown: string;
} {
  const op = item.record.op;
  const mutationId = item.record.mutationId;
  const clientSeq = item.record.clientSeq;
  const status = item.source === "outbox" ? item.record.status : "dead_letter";
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const title = op.payload.title?.trim() || op.entityId;
    const body = op.payload.contentMarkdown ?? "";
    return {
      entityId: op.entityId,
      clientSeq,
      markdown: [
        `<!-- inkade-escape: source=${item.source} mutationId=${mutationId} seq=${clientSeq} status=${status} op=${op.op} entityType=document entityId=${op.entityId} spaceId=${op.payload.spaceId} -->`,
        `# ${title}`,
        "",
        body,
      ].join("\n"),
    };
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    const conflict = item.source === "outbox" ? item.record.conflictDetail : undefined;
    const sentSnapshot = item.source === "outbox" ? item.record.sentContentSnapshot : undefined;
    const localBody =
      op.contentMarkdown ?? sentSnapshot ?? conflict?.localContentMarkdown ?? "";
    const lines = [
      `<!-- inkade-escape: source=${item.source} mutationId=${mutationId} seq=${clientSeq} status=${status} op=${op.op} entityId=${op.documentId} baseVersion=${op.baseVersion} -->`,
      localBody,
    ];
    if (conflict) {
      lines.push(
        "",
        "---",
        "",
        `## Server Version Snapshot (v${conflict.serverVersion} · ${conflict.reason})`,
        "",
        conflict.serverContentMarkdown,
      );
    }
    return { entityId: op.documentId, clientSeq, markdown: lines.join("\n") };
  }
  const summary = describeEscapeMutationSummary(op);
  return { entityId: summary.targetLabel, clientSeq, markdown: "" };
}

function buildReadmeText(
  bundle: OutboxEscapeBundle,
  draftCount: number,
  supplementalDraftCount: number,
): string {
  return [
    "Inkade Offline Outbox Escape Export",
    "==================================",
    "",
    `Exported At : ${bundle.exportedAt}`,
    `Namespace   : ${bundle.namespace}`,
    `Mutations   : ${bundle.mutations.length}`,
    `Dead Letters: ${bundle.deadLetters.length}`,
    `Drafts (.md): ${draftCount}`,
    `Local Drafts: ${supplementalDraftCount}`,
    `Attachments : ${bundle.pendingBlobs.length}`,
    "",
    "Contents:",
    "- outbox-manifest.json : Full structured outbox mutations, dead letters, and attachment metadata.",
    "- drafts/*.md          : Human-readable Markdown files for unsynced/conflicted/dead-lettered documents and local DraftSafetyController drafts.",
    "- supplemental-drafts.json : Structured local drafts collected from app-layer DraftSafetyController storage.",
    "- attachments/*        : Raw binary attachments staged offline before upload.",
    "",
    "How to recover:",
    "1. Open files in drafts/ with any Markdown editor or re-import into Inkade.",
    "2. Keep outbox-manifest.json if diagnosing failed sync mutations with support or CLI.",
    "",
  ].join("\n");
}

/**
 * Builds the in-archive file map (README, manifest, Markdown drafts, decoded attachments) without
 * compressing anything, so callers that merge several namespaces never zip just to unzip again.
 */
function buildEscapeZipFiles(
  bundle: OutboxEscapeBundle,
  supplementalDrafts: readonly SupplementalEscapeDraft[],
): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const draftItems = collectDraftEntries(bundle);

  files["README.txt"] = strToU8(
    buildReadmeText(bundle, draftItems.length, supplementalDrafts.length),
  );

  const manifestPayload = {
    exportedAt: bundle.exportedAt,
    namespace: bundle.namespace,
    mutations: bundle.mutations,
    deadLetters: bundle.deadLetters,
    pendingBlobs: bundle.pendingBlobs.map((blob) => {
      const { base64: _omitBase64, ...meta } = blob;
      return meta;
    }),
  };
  files["outbox-manifest.json"] = strToU8(JSON.stringify(manifestPayload, null, 2));

  for (const item of draftItems) {
    const formatted = formatDraftMarkdownFile(item);
    const safeEntityId = sanitizeZipSegment(formatted.entityId, "document");
    const zipPath = assignUniqueZipPath(
      files,
      `drafts/${formatted.clientSeq}-${safeEntityId}`,
      ".md",
    );
    files[zipPath] = strToU8(formatted.markdown);
  }

  if (supplementalDrafts.length > 0) {
    files["supplemental-drafts.json"] = strToU8(
      JSON.stringify({ drafts: supplementalDrafts }, null, 2),
    );
    for (const draft of supplementalDrafts) {
      const safeId = sanitizeZipSegment(draft.id, "draft");
      const zipPath = assignUniqueZipPath(files, `drafts/local-${safeId}`, ".md");
      files[zipPath] = strToU8(`# ${draft.title || draft.id}\n\n${draft.contentMarkdown}`);
    }
  }

  for (const blob of bundle.pendingBlobs) {
    const safeId = sanitizeZipSegment(blob.attachmentId, "attachment");
    const safeName = sanitizeZipSegment(blob.filename, "attachment.bin");
    const path = `attachments/${safeId}-${safeName}`;
    const finalPath = path in files ? assignUniqueZipPath(files, path, "") : path;
    files[finalPath] = decodeBase64ToBytes(blob.base64);
  }

  return files;
}

/**
 * Builds a valid ZIP archive containing `README.txt`, `outbox-manifest.json`,
 * `drafts/<seq>-<entityId>.md`, optional app-layer supplemental drafts, and decoded
 * `attachments/<attachmentId>-<filename>` files.
 */
export function buildEscapeZipBytes(
  bundle: OutboxEscapeBundle,
  supplementalDrafts: readonly SupplementalEscapeDraft[] = [],
): Uint8Array {
  return zipSync(buildEscapeZipFiles(bundle, supplementalDrafts), { level: 6 });
}

/**
 * Builds a combined single-file Markdown escape export for clipboard copy or quick download.
 */
export function buildEscapeMarkdownText(
  bundle: OutboxEscapeBundle,
  supplementalDrafts: readonly SupplementalEscapeDraft[] = [],
): string {
  const sections: string[] = [
    "# Inkade Offline Outbox Escape Export",
    "",
    `- Exported At: \`${bundle.exportedAt}\``,
    `- Namespace: \`${bundle.namespace}\``,
    `- Pending Mutations: ${bundle.mutations.length}`,
    `- Dead Letters: ${bundle.deadLetters.length}`,
    `- Pending Attachments: ${bundle.pendingBlobs.length}`,
    "",
  ];

  const draftItems = collectDraftEntries(bundle);
  if (draftItems.length > 0) {
    sections.push("## Document Drafts", "");
    for (const item of draftItems) {
      const formatted = formatDraftMarkdownFile(item);
      sections.push(
        `### [${item.source}] seq ${formatted.clientSeq} — \`${formatted.entityId}\``,
        "",
        formatted.markdown,
        "",
      );
    }
  }

  const nonDocMutations = bundle.mutations.filter((m) => !isDocumentDraftOp(m.op));
  if (nonDocMutations.length > 0) {
    sections.push("## Other Pending Operations", "");
    for (const m of nonDocMutations) {
      const summary = describeEscapeMutationSummary(m.op);
      sections.push(
        `### seq ${m.clientSeq} · \`${summary.opLabel}\` · \`${summary.targetLabel}\` (${m.status})`,
        "",
        "```json",
        JSON.stringify(m.op, null, 2),
        "```",
        "",
      );
    }
  }

  if (bundle.deadLetters.length > 0) {
    const nonDocDead = bundle.deadLetters.filter((d) => !isDocumentDraftOp(d.op));
    if (nonDocDead.length > 0) {
      sections.push("## Failed Dead-Letter Operations", "");
      for (const d of nonDocDead) {
        const summary = describeEscapeMutationSummary(d.op);
        sections.push(
          `### seq ${d.clientSeq} · \`${summary.opLabel}\` · \`${summary.targetLabel}\` (${d.errorCode})`,
          "",
          `> ${d.errorMessage}`,
          "",
          "```json",
          JSON.stringify(d.op, null, 2),
          "```",
          "",
        );
      }
    }
  }

  if (supplementalDrafts.length > 0) {
    sections.push("## Local Unsaved Drafts", "");
    for (const draft of supplementalDrafts) {
      sections.push(
        `### ${draft.title || draft.id}`,
        "",
        `- Draft ID: \`${draft.id}\``,
        `- Updated At: \`${draft.updatedAt}\``,
        "",
        draft.contentMarkdown,
        "",
      );
    }
  }

  if (bundle.pendingBlobs.length > 0) {
    sections.push("## Pending Offline Attachments", "");
    for (const blob of bundle.pendingBlobs) {
      sections.push(
        `- \`${blob.attachmentId}\` (${blob.filename}, ${blob.mimeType}, ${blob.byteSize} B, status: ${blob.status})`,
      );
    }
    sections.push("");
  }

  return sections.join("\n");
}

/**
 * Triggers a browser download via `@inkade/ui`'s `saveBlob` with clean URL revocation.
 */
export function triggerBrowserDownload(
  bytes: Uint8Array | string,
  filename: string,
  mimeType: string,
): void {
  if (typeof bytes === "string") {
    saveBlob(new Blob([bytes], { type: mimeType }), filename);
    return;
  }
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    // The view spans the whole buffer, so the Blob can reference it without copying the archive.
    saveBlob(new Blob([bytes.buffer], { type: mimeType }), filename);
    return;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  saveBlob(new Blob([copy], { type: mimeType }), filename);
}
