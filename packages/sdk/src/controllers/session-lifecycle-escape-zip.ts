import type { SyncMutationOp } from "@inkade/core";
import type {
  DeadLetterRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
} from "@inkade/sync-engine";
import { nowIsoFrom, SessionExitExportError } from "./session-lifecycle-escape-core.ts";
import type {
  ArchiveCodec,
  IsolatedOwnerDraft,
  PlatformSessionAdapter,
  SessionExitBackupReceipt,
  SupplementalEscapeDraft,
} from "./session-lifecycle-types.ts";
import { CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core/pure";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface EscapeBundleEntry {
  readonly namespace: string;
  readonly bundle: OutboxEscapeBundle;
}

interface ParsedManifest {
  readonly mutations?: readonly { readonly mutationId?: unknown }[] | undefined;
  readonly deadLetters?: readonly { readonly mutationId?: unknown }[] | undefined;
  readonly pendingBlobs?: readonly { readonly attachmentId?: unknown }[] | undefined;
}

type DraftSourceRecord =
  | { readonly source: "outbox"; readonly record: OutboxMutationRecord }
  | { readonly source: "dead_letter"; readonly record: DeadLetterRecord };

function decodeBase64ToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/[\r\n\s]/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i] ?? "A"));
    const c1 = Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 1] ?? "A"));
    const c2 = clean[i + 2] === "=" ? 0 : Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 2] ?? "A"));
    const c3 = clean[i + 3] === "=" ? 0 : Math.max(0, BASE64_ALPHABET.indexOf(clean[i + 3] ?? "A"));
    bytes.push((c0 << 2) | (c1 >> 4));
    if (clean[i + 2] !== "=") bytes.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    if (clean[i + 3] !== "=") bytes.push(((c2 & 0x03) << 6) | c3);
  }
  return new Uint8Array(bytes);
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
  if (!(candidate in files)) return candidate;
  let suffix = 2;
  while (`${basePathWithoutExt}-${suffix}${ext}` in files) {
    suffix += 1;
  }
  return `${basePathWithoutExt}-${suffix}${ext}`;
}

function isDocumentDraftOp(op: SyncMutationOp): boolean {
  return (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) || op.op === SYNC_OP_NAMES.byKey.ProsePatch;
}

function formatDraftMarkdownEntry(item: DraftSourceRecord): {
  readonly entityId: string;
  readonly clientSeq: number;
  readonly markdown: string;
} {
  const op = item.record.op;
  const clientSeq = item.record.clientSeq;
  const status = item.source === "outbox" ? item.record.status : "dead_letter";
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const title = op.payload.title?.trim() || op.entityId;
    const body = op.payload.contentMarkdown ?? "";
    return {
      entityId: op.entityId,
      clientSeq,
      markdown: [
        `<!-- inkade-escape: source=${item.source} mutationId=${item.record.mutationId} seq=${clientSeq} status=${status} entityId=${op.entityId} -->`,
        `# ${title}`,
        "",
        body,
      ].join("\n"),
    };
  }
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    const sent = item.source === "outbox" ? item.record.sentContentSnapshot : undefined;
    const conflict = item.source === "outbox" ? item.record.conflictDetail : undefined;
    const localBody = op.contentMarkdown ?? sent ?? conflict?.localContentMarkdown ?? "";
    return {
      entityId: op.documentId,
      clientSeq,
      markdown: [
        `<!-- inkade-escape: source=${item.source} mutationId=${item.record.mutationId} seq=${clientSeq} status=${status} entityId=${op.documentId} -->`,
        localBody,
      ].join("\n"),
    };
  }
  return { entityId: "unknown", clientSeq, markdown: "" };
}

function collectBundleDraftEntries(bundle: OutboxEscapeBundle): DraftSourceRecord[] {
  const items: DraftSourceRecord[] = [];
  for (const record of bundle.mutations) {
    if (isDocumentDraftOp(record.op)) items.push({ source: "outbox", record });
  }
  for (const record of bundle.deadLetters) {
    if (isDocumentDraftOp(record.op)) items.push({ source: "dead_letter", record });
  }
  return items;
}

function populateNamespaceZipFiles(
  files: Record<string, Uint8Array>,
  prefix: string,
  bundle: OutboxEscapeBundle,
): void {
  const drafts = collectBundleDraftEntries(bundle);
  files[`${prefix}README.txt`] = textEncoder.encode(
    `Namespace: ${bundle.namespace}\nMutations: ${bundle.mutations.length}\nDeadLetters: ${bundle.deadLetters.length}\nAttachments: ${bundle.pendingBlobs.length}\n`,
  );
  const manifest = {
    exportedAt: bundle.exportedAt,
    namespace: bundle.namespace,
    mutations: bundle.mutations,
    deadLetters: bundle.deadLetters,
    pendingBlobs: bundle.pendingBlobs.map((blob) => {
      const { base64: _omitBase64, ...meta } = blob;
      return meta;
    }),
  };
  files[`${prefix}outbox-manifest.json`] = textEncoder.encode(JSON.stringify(manifest, null, 2));

  for (const item of drafts) {
    const formatted = formatDraftMarkdownEntry(item);
    const safeId = sanitizeZipSegment(formatted.entityId, "document");
    const zipPath = assignUniqueZipPath(files, `${prefix}drafts/${formatted.clientSeq}-${safeId}`, ".md");
    files[zipPath] = textEncoder.encode(formatted.markdown);
  }
  for (const blob of bundle.pendingBlobs) {
    const safeId = sanitizeZipSegment(blob.attachmentId, "attachment");
    const safeName = sanitizeZipSegment(blob.filename, "attachment.bin");
    const basePath = `${prefix}attachments/${safeId}-${safeName}`;
    const finalPath = basePath in files ? assignUniqueZipPath(files, basePath, "") : basePath;
    files[finalPath] = decodeBase64ToBytes(blob.base64);
  }
}

function buildEscapeArchiveFiles(
  bundles: readonly EscapeBundleEntry[],
  supplementalDrafts: readonly SupplementalEscapeDraft[],
  prefixNamespaces: boolean,
  exportedAt: string,
): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const { namespace, bundle } of bundles) {
    const prefix = prefixNamespaces ? `namespace-${sanitizeZipSegment(namespace, "ns")}/` : "";
    populateNamespaceZipFiles(files, prefix, bundle);
  }
  if (supplementalDrafts.length > 0) {
    files["supplemental-drafts.json"] = textEncoder.encode(
      JSON.stringify({ drafts: supplementalDrafts }, null, 2),
    );
    for (const draft of supplementalDrafts) {
      const safeId = sanitizeZipSegment(draft.id, "draft");
      const zipPath = assignUniqueZipPath(files, `drafts/local-${safeId}`, ".md");
      files[zipPath] = textEncoder.encode(`# ${draft.title || draft.id}\n\n${draft.contentMarkdown}`);
    }
  }
  files["SESSION-EXIT-README.txt"] = textEncoder.encode(
    `Inkade offline backup\nExportedAt: ${exportedAt}\nNamespaces: ${bundles.length}\nSupplementalDrafts: ${supplementalDrafts.length}\n`,
  );
  return files;
}

function parseVerifiedJsonObject(bytes: Uint8Array | undefined, label: string): Record<string, unknown> {
  if (!bytes) {
    throw new SessionExitExportError(`Backup archive is missing ${label}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(bytes));
  } catch (error) {
    throw new SessionExitExportError(`Backup ${label} is corrupt`, { cause: error });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SessionExitExportError(`Backup ${label} is invalid`);
  }
  return parsed as Record<string, unknown>;
}

function collectEntryFieldIds(value: unknown, field: string): {
  readonly count: number;
  readonly ids: Set<unknown>;
} {
  if (!Array.isArray(value)) return { count: 0, ids: new Set() };
  const ids = new Set<unknown>();
  for (const item of value) {
    if (item && typeof item === "object" && field in item) {
      ids.add((item as Readonly<Record<string, unknown>>)[field]);
    }
  }
  return { count: value.length, ids };
}

function verifyManifestEntries(
  manifest: ParsedManifest,
  bundle: OutboxEscapeBundle,
  namespace: string,
): void {
  const manifestMutations = collectEntryFieldIds(manifest.mutations, "mutationId");
  const manifestDeadLetters = collectEntryFieldIds(manifest.deadLetters, "mutationId");
  const manifestBlobs = collectEntryFieldIds(manifest.pendingBlobs, "attachmentId");
  if (
    manifestMutations.count !== bundle.mutations.length ||
    manifestDeadLetters.count !== bundle.deadLetters.length ||
    manifestBlobs.count !== bundle.pendingBlobs.length
  ) {
    throw new SessionExitExportError(`Backup manifest counts for ${namespace} do not match stores`);
  }
  for (const m of bundle.mutations) {
    if (!manifestMutations.ids.has(m.mutationId)) {
      throw new SessionExitExportError(`Backup archive lost mutation ${m.mutationId} of ${namespace}`);
    }
  }
  for (const d of bundle.deadLetters) {
    if (!manifestDeadLetters.ids.has(d.mutationId)) {
      throw new SessionExitExportError(`Backup archive lost dead letter ${d.mutationId} of ${namespace}`);
    }
  }
  for (const b of bundle.pendingBlobs) {
    if (!manifestBlobs.ids.has(b.attachmentId)) {
      throw new SessionExitExportError(`Backup archive lost attachment ${b.attachmentId} of ${namespace}`);
    }
  }
}

function verifyNamespaceDraftAndAttachmentFiles(
  entryKeys: readonly string[],
  prefix: string,
  bundle: OutboxEscapeBundle,
  namespace: string,
): void {
  const expectedDrafts = collectBundleDraftEntries(bundle).length;
  const draftPrefix = `${prefix}drafts/`;
  const bundleDraftFiles = entryKeys.filter(
    (key) => key.startsWith(draftPrefix) && !key.startsWith(`${draftPrefix}local-`) && key.endsWith(".md"),
  );
  if (bundleDraftFiles.length < expectedDrafts) {
    throw new SessionExitExportError(`Backup archive lost draft markdown files of ${namespace}`);
  }
  const blobFiles = entryKeys.filter((key) => key.startsWith(`${prefix}attachments/`));
  if (blobFiles.length < bundle.pendingBlobs.length) {
    throw new SessionExitExportError(`Backup archive lost attachment payloads of ${namespace}`);
  }
}

function verifyEscapeArchiveBytes(
  codec: ArchiveCodec,
  bytes: Uint8Array,
  bundles: readonly EscapeBundleEntry[],
  supplementalDrafts: readonly SupplementalEscapeDraft[],
  prefixNamespaces: boolean,
): void {
  let entries: Readonly<Record<string, Uint8Array>>;
  try {
    entries = codec.unzip(bytes);
  } catch (error) {
    throw new SessionExitExportError("Backup archive is not a readable ZIP", { cause: error });
  }
  const entryKeys = Object.keys(entries);
  if (entryKeys.length === 0) {
    throw new SessionExitExportError("Backup archive is empty");
  }
  for (const { namespace, bundle } of bundles) {
    const prefix = prefixNamespaces ? `namespace-${sanitizeZipSegment(namespace, "ns")}/` : "";
    const manifest = parseVerifiedJsonObject(
      entries[`${prefix}outbox-manifest.json`],
      `${namespace} outbox-manifest.json`,
    ) as ParsedManifest;
    verifyManifestEntries(manifest, bundle, namespace);
    verifyNamespaceDraftAndAttachmentFiles(entryKeys, prefix, bundle, namespace);
  }
  if (supplementalDrafts.length > 0) {
    const parsed = parseVerifiedJsonObject(entries["supplemental-drafts.json"], "supplemental-drafts.json");
    const foundDrafts = collectEntryFieldIds(parsed.drafts, "id");
    for (const draft of supplementalDrafts) {
      if (!foundDrafts.ids.has(draft.id)) {
        throw new SessionExitExportError(`Backup archive lost supplemental draft ${draft.id}`);
      }
    }
    const localFiles = entryKeys.filter((k) => k.startsWith("drafts/local-") && k.endsWith(".md"));
    if (localFiles.length < supplementalDrafts.length) {
      throw new SessionExitExportError("Backup archive lost supplemental draft markdown files");
    }
  }
}

export function buildAndVerifyIsolatedDraftArchive(
  codec: ArchiveCodec,
  ownerKey: string,
  drafts: readonly IsolatedOwnerDraft[],
  exportedAt: string,
): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "ISOLATED-DRAFTS-MANIFEST.json": textEncoder.encode(
      JSON.stringify({ exportedAt, ownerKey, drafts }, null, 2),
    ),
  };
  for (const draft of drafts) {
    const safeId = sanitizeZipSegment(draft.id, "draft");
    const zipPath = assignUniqueZipPath(files, `personal-drafts/${safeId}`, ".md");
    files[zipPath] = textEncoder.encode(`# ${draft.title || draft.id}\n\n${draft.contentMarkdown}`);
  }
  const bytes = codec.zip(files);
  let unzipped: Readonly<Record<string, Uint8Array>>;
  try {
    unzipped = codec.unzip(bytes);
  } catch (error) {
    throw new SessionExitExportError("Isolated draft backup archive is not a readable ZIP", {
      cause: error,
    });
  }
  const parsed = parseVerifiedJsonObject(
    unzipped["ISOLATED-DRAFTS-MANIFEST.json"],
    "ISOLATED-DRAFTS-MANIFEST.json",
  );
  const manifestDrafts = Array.isArray(parsed.drafts) ? parsed.drafts : [];
  if (parsed.ownerKey !== ownerKey || manifestDrafts.length !== drafts.length) {
    throw new SessionExitExportError("Isolated draft backup archive failed verification");
  }
  for (const draft of drafts) {
    const matched = manifestDrafts.some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === "object" &&
        (entry as { readonly id?: unknown }).id === draft.id &&
        (entry as { readonly ownerKey?: unknown }).ownerKey === ownerKey,
    );
    if (!matched) {
      throw new SessionExitExportError(`Isolated draft backup lost draft ${draft.id}`);
    }
  }
  return bytes;
}

export async function executeVerifiedBackupExport(
  adapter: PlatformSessionAdapter,
  options?: { readonly filename?: string | undefined; readonly deliver?: boolean | undefined },
): Promise<SessionExitBackupReceipt> {
  await adapter.flushAllDrafts();
  const namespaces = await adapter.listNamespaces();
  const bundles: EscapeBundleEntry[] = [];
  for (const ns of namespaces) {
    bundles.push({ namespace: ns, bundle: await adapter.exportEscapeBundle(ns) });
  }
  const supplementalDrafts = adapter.exportSupplementalEscapeDrafts
    ? await adapter.exportSupplementalEscapeDrafts()
    : [];
  if (bundles.length === 0 && supplementalDrafts.length === 0) {
    throw new SessionExitExportError("No namespace or local draft is available to export");
  }

  const exportedAt = nowIsoFrom(adapter);
  const prefixNamespaces = bundles.length > 1;
  const files = buildEscapeArchiveFiles(bundles, supplementalDrafts, prefixNamespaces, exportedAt);
  const bytes = adapter.archiveCodec.zip(files);
  verifyEscapeArchiveBytes(adapter.archiveCodec, bytes, bundles, supplementalDrafts, prefixNamespaces);

  const filename = options?.filename ?? `inkade-signout-backup-${exportedAt.replace(/[:.]/g, "-")}.zip`;
  if (options?.deliver !== false) {
    await adapter.deliverBackup(bytes, filename);
  }
  const counts = bundles.reduce(
    (acc, { bundle }) => ({
      mutations: acc.mutations + bundle.mutations.length,
      deadLetters: acc.deadLetters + bundle.deadLetters.length,
      attachments: acc.attachments + bundle.pendingBlobs.length,
    }),
    { mutations: 0, deadLetters: 0, attachments: 0 },
  );
  return {
    filename,
    byteSize: bytes.byteLength,
    namespaces: bundles.length,
    mutations: counts.mutations,
    deadLetters: counts.deadLetters,
    attachments: counts.attachments,
    supplementalDrafts: supplementalDrafts.length,
    verifiedAt: exportedAt,
  };
}
