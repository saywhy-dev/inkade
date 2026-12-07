import { saveBlob } from "@inkade/ui";
import type {
  DeadLetterRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
} from "@inkade/sync-engine";
import { strToU8, zipSync } from "fflate";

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

type DraftSourceRecord =
  | { readonly source: "outbox"; readonly record: OutboxMutationRecord }
  | { readonly source: "dead_letter"; readonly record: DeadLetterRecord };

function collectDraftEntries(bundle: OutboxEscapeBundle): DraftSourceRecord[] {
  const items: DraftSourceRecord[] = [];
  for (const record of bundle.mutations) {
    if (
      record.op.kind === "document.create" ||
      record.op.kind === "document.update_content"
    ) {
      items.push({ source: "outbox", record });
    }
  }
  for (const record of bundle.deadLetters) {
    if (
      record.op.kind === "document.create" ||
      record.op.kind === "document.update_content"
    ) {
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
  if (item.source === "outbox") {
    const { record } = item;
    const { op } = record;
    if (op.kind === "document.create") {
      const title = op.input.title?.trim() || op.entityId;
      const body = op.input.contentMarkdown ?? "";
      return {
        entityId: op.entityId,
        clientSeq: record.clientSeq,
        markdown: [
          `<!-- inkade-escape: source=outbox mutationId=${record.mutationId} seq=${record.clientSeq} status=${record.status} kind=${op.kind} entityId=${op.entityId} spaceId=${op.input.spaceId} -->`,
          `# ${title}`,
          "",
          body,
        ].join("\n"),
      };
    }
    if (op.kind === "document.update_content") {
      const conflict = record.conflictDetail;
      const localBody =
        op.contentMarkdown ?? record.sentContentSnapshot ?? conflict?.localContentMarkdown ?? "";
      const lines = [
        `<!-- inkade-escape: source=outbox mutationId=${record.mutationId} seq=${record.clientSeq} status=${record.status} kind=${op.kind} entityId=${op.entityId} baseVersion=${op.baseVersion} -->`,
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
      return { entityId: op.entityId, clientSeq: record.clientSeq, markdown: lines.join("\n") };
    }
    return { entityId: op.entityId, clientSeq: record.clientSeq, markdown: "" };
  }

  const { record } = item;
  const { op } = record;
  if (op.kind === "document.create") {
    const title = op.input.title?.trim() || op.entityId;
    return {
      entityId: op.entityId,
      clientSeq: record.clientSeq,
      markdown: [
        `<!-- inkade-escape: source=dead_letter mutationId=${record.mutationId} seq=${record.clientSeq} status=dead_letter kind=${op.kind} entityId=${op.entityId} spaceId=${op.input.spaceId} -->`,
        `# ${title}`,
        "",
        op.input.contentMarkdown ?? "",
      ].join("\n"),
    };
  }
  if (op.kind === "document.update_content") {
    return {
      entityId: op.entityId,
      clientSeq: record.clientSeq,
      markdown: [
        `<!-- inkade-escape: source=dead_letter mutationId=${record.mutationId} seq=${record.clientSeq} status=dead_letter kind=${op.kind} entityId=${op.entityId} baseVersion=${op.baseVersion} -->`,
        op.contentMarkdown ?? "",
      ].join("\n"),
    };
  }
  return { entityId: op.entityId, clientSeq: record.clientSeq, markdown: "" };
}

function buildReadmeText(bundle: OutboxEscapeBundle, draftCount: number): string {
  return [
    "Inkade Offline Outbox Escape Export",
    "==================================",
    "",
    `Exported At : ${bundle.exportedAt}`,
    `Namespace   : ${bundle.namespace}`,
    `Mutations   : ${bundle.mutations.length}`,
    `Dead Letters: ${bundle.deadLetters.length}`,
    `Drafts (.md): ${draftCount}`,
    `Attachments : ${bundle.pendingBlobs.length}`,
    "",
    "Contents:",
    "- outbox-manifest.json : Full structured outbox mutations, dead letters, and attachment metadata.",
    "- drafts/*.md          : Human-readable Markdown files for unsynced/conflicted/dead-lettered documents.",
    "- attachments/*        : Raw binary attachments staged offline before upload.",
    "",
    "How to recover:",
    "1. Open files in drafts/ with any Markdown editor or re-import into Inkade.",
    "2. Keep outbox-manifest.json if diagnosing failed sync mutations with support or CLI.",
    "",
  ].join("\n");
}

/**
 * Builds a valid ZIP archive containing `README.txt`, `outbox-manifest.json`,
 * `drafts/<seq>-<entityId>.md`, and decoded `attachments/<attachmentId>-<filename>` files.
 */
export function buildEscapeZipBytes(bundle: OutboxEscapeBundle): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const draftItems = collectDraftEntries(bundle);

  files["README.txt"] = strToU8(buildReadmeText(bundle, draftItems.length));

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

  for (const blob of bundle.pendingBlobs) {
    const safeId = sanitizeZipSegment(blob.attachmentId, "attachment");
    const safeName = sanitizeZipSegment(blob.filename, "attachment.bin");
    const path = `attachments/${safeId}-${safeName}`;
    const finalPath = path in files ? assignUniqueZipPath(files, path, "") : path;
    files[finalPath] = decodeBase64ToBytes(blob.base64);
  }

  return zipSync(files, { level: 6 });
}

/**
 * Builds a combined single-file Markdown escape export for clipboard copy or quick download.
 */
export function buildEscapeMarkdownText(bundle: OutboxEscapeBundle): string {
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

  const nonDocMutations = bundle.mutations.filter(
    (m) => m.op.kind !== "document.create" && m.op.kind !== "document.update_content",
  );
  if (nonDocMutations.length > 0) {
    sections.push("## Other Pending Operations", "");
    for (const m of nonDocMutations) {
      sections.push(
        `### seq ${m.clientSeq} · \`${m.op.kind}\` · \`${m.op.entityId}\` (${m.status})`,
        "",
        "```json",
        JSON.stringify(m.op, null, 2),
        "```",
        "",
      );
    }
  }

  if (bundle.deadLetters.length > 0) {
    const nonDocDead = bundle.deadLetters.filter(
      (d) => d.op.kind !== "document.create" && d.op.kind !== "document.update_content",
    );
    if (nonDocDead.length > 0) {
      sections.push("## Failed Dead-Letter Operations", "");
      for (const d of nonDocDead) {
        sections.push(
          `### seq ${d.clientSeq} · \`${d.op.kind}\` · \`${d.op.entityId}\` (${d.errorCode})`,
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
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  saveBlob(new Blob([copy], { type: mimeType }), filename);
}
