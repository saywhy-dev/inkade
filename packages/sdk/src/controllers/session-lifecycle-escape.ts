import type { SyncMutationOp } from "@inkade/core";
import type {
  DeadLetterRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
} from "@inkade/sync-engine";
import type {
  ArchiveCodec,
  IsolatedOwnerDraft,
  IsolatedOwnerEscapeBundle,
  IsolatedOwnerEscapeBundleNamespace,
  NamespaceInspectionResult,
  PlatformSessionAdapter,
  PurgeNamespacesOutcome,
  RevocationDraftCandidate,
  SessionExitBackupReceipt,
  SessionExitNamespaceRisk,
  SessionExitRiskReport,
  SessionExitRiskTotals,
  SessionIdentity,
  SupplementalEscapeDraft,
  SupplementalInspectionResult,
} from "./session-lifecycle-types.ts";

export class SessionExitExportError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "SessionExitExportError";
  }
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface EscapeBundleEntry {
  readonly namespace: string;
  readonly bundle: OutboxEscapeBundle;
}

export interface CollectInspectionOptions {
  readonly flushDrafts?: boolean | undefined;
  readonly namespacesOverride?: readonly string[] | undefined;
  readonly includeSupplemental?: boolean | undefined;
  readonly syncError?: string | undefined;
}

export interface DraftIsolationOutcome {
  readonly isolatedDraftCount: number;
  readonly isolatedDraftsVerified: boolean;
  readonly isolatedDraftIds: readonly string[];
  readonly rejectedCandidateCount: number;
  readonly isolationError?: string | undefined;
}

interface ParsedManifest {
  readonly mutations?: readonly { readonly mutationId?: unknown }[] | undefined;
  readonly deadLetters?: readonly { readonly mutationId?: unknown }[] | undefined;
  readonly pendingBlobs?: readonly { readonly attachmentId?: unknown }[] | undefined;
}

type DraftSourceRecord =
  | { readonly source: "outbox"; readonly record: OutboxMutationRecord }
  | { readonly source: "dead_letter"; readonly record: DeadLetterRecord };

export function formatLifecycleError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function nowIsoFrom(adapter: PlatformSessionAdapter): string {
  const ms = adapter.now ? adapter.now() : Date.now();
  return new Date(ms).toISOString();
}

export function isSameIdentity(a: SessionIdentity, b: SessionIdentity): boolean {
  return a.endpoint === b.endpoint && a.accountId === b.accountId && a.sessionId === b.sessionId;
}

export function isExactSameIdentityState(a: SessionIdentity | null, b: SessionIdentity | null): boolean {
  if (a === null || b === null) return a === b;
  return isSameIdentity(a, b) && a.workspaceId === b.workspaceId && a.ownerKey === b.ownerKey;
}

export function matchesAuthIdentity(
  current: SessionIdentity | null,
  incoming: Partial<Pick<SessionIdentity, "endpoint" | "accountId" | "sessionId">> | undefined,
  requireAllFields: boolean,
): "match" | "no_active_session" | "identity_mismatch" {
  if (!current) return "no_active_session";
  if (requireAllFields) {
    if (!incoming || !incoming.endpoint || !incoming.accountId || !incoming.sessionId) {
      return "identity_mismatch";
    }
    const exact =
      incoming.endpoint === current.endpoint &&
      incoming.accountId === current.accountId &&
      incoming.sessionId === current.sessionId;
    return exact ? "match" : "identity_mismatch";
  }
  if (!incoming) return "match";
  if (incoming.endpoint !== undefined && incoming.endpoint !== current.endpoint) return "identity_mismatch";
  if (incoming.accountId !== undefined && incoming.accountId !== current.accountId) return "identity_mismatch";
  if (incoming.sessionId !== undefined && incoming.sessionId !== current.sessionId) return "identity_mismatch";
  return "match";
}

export async function runWithBoundedTimeout(
  task: () => Promise<void>,
  timeoutMs: number,
): Promise<{ readonly timedOut: boolean; readonly error?: string | undefined }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const runPromise = Promise.resolve()
    .then(task)
    .then(
      () => {
        settled = true;
        return { timedOut: false as const };
      },
      (error: unknown) => {
        settled = true;
        return { timedOut: false as const, error: formatLifecycleError(error) };
      },
    );
  const timeoutPromise = new Promise<{ readonly timedOut: true }>((resolve) => {
    timer = setTimeout(() => {
      if (!settled) resolve({ timedOut: true });
    }, timeoutMs);
  });
  try {
    return await Promise.race([runPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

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
  return (op.op === "object.upsert" && op.entityType === "document") || op.op === "prose.patch";
}

function formatDraftMarkdownEntry(item: DraftSourceRecord): {
  readonly entityId: string;
  readonly clientSeq: number;
  readonly markdown: string;
} {
  const op = item.record.op;
  const clientSeq = item.record.clientSeq;
  const status = item.source === "outbox" ? item.record.status : "dead_letter";
  if (op.op === "object.upsert" && op.entityType === "document") {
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
  if (op.op === "prose.patch") {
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

function normalizeNamespaceRisk(risk: NamespaceInspectionResult): SessionExitNamespaceRisk {
  const blockedDependencies = risk.blockedDependencies ?? 0;
  const total =
    risk.pending +
    risk.conflicts +
    risk.deadLetters +
    risk.attachments +
    risk.mergeReviews +
    blockedDependencies;
  return {
    namespace: risk.namespace,
    pending: risk.pending,
    conflicts: risk.conflicts,
    deadLetters: risk.deadLetters,
    attachments: risk.attachments,
    mergeReviews: risk.mergeReviews,
    blockedDependencies,
    total,
  };
}

function buildBlockedInspectionReport(
  checkedAt: string,
  generation: number,
  namespaces: readonly SessionExitNamespaceRisk[],
  failedNamespaces: readonly string[],
  supplemental: SupplementalInspectionResult,
  inspectionErrors: number,
  errorMessages: readonly string[],
  syncError?: string,
): SessionExitRiskReport {
  const sum = namespaces.reduce(
    (acc, n) => ({
      pending: acc.pending + n.pending,
      conflicts: acc.conflicts + n.conflicts,
      deadLetters: acc.deadLetters + n.deadLetters,
      attachments: acc.attachments + n.attachments,
      mergeReviews: acc.mergeReviews + n.mergeReviews,
      blockedDependencies: acc.blockedDependencies + n.blockedDependencies,
    }),
    { pending: 0, conflicts: 0, deadLetters: 0, attachments: 0, mergeReviews: 0, blockedDependencies: 0 },
  );
  const all =
    sum.pending +
    sum.conflicts +
    sum.deadLetters +
    sum.attachments +
    sum.mergeReviews +
    sum.blockedDependencies +
    supplemental.localDrafts +
    supplemental.createQueueItems +
    inspectionErrors;
  const totals: SessionExitRiskTotals = {
    ...sum,
    localDrafts: supplemental.localDrafts,
    createQueueItems: supplemental.createQueueItems,
    inspectionErrors,
    all,
  };
  const nsSig = [...namespaces]
    .sort((a, b) => a.namespace.localeCompare(b.namespace))
    .map(
      (ns) =>
        `${ns.namespace}:${ns.pending},${ns.conflicts},${ns.deadLetters},${ns.attachments},${ns.mergeReviews},${ns.blockedDependencies}`,
    )
    .join("|");
  return {
    checkedAt,
    generation,
    namespaces,
    failedNamespaces,
    totals,
    blocked: all > 0 || Boolean(syncError),
    fingerprint: `${nsSig}#d=${totals.localDrafts},q=${totals.createQueueItems},e=${totals.inspectionErrors}`,
    ...(syncError ? { syncError } : {}),
    ...(errorMessages.length > 0 ? { inspectionErrorMessages: errorMessages } : {}),
  };
}

export async function collectInspectionReportWithAdapter(
  adapter: PlatformSessionAdapter,
  gen: number,
  options?: CollectInspectionOptions,
): Promise<SessionExitRiskReport> {
  let inspectionErrors = 0;
  const errorMessages: string[] = [];

  if (options?.flushDrafts !== false) {
    try {
      await adapter.flushAllDrafts();
    } catch (error) {
      inspectionErrors += 1;
      errorMessages.push(`flushAllDrafts failed: ${formatLifecycleError(error)}`);
    }
  }

  let targetNamespaces: readonly string[] = [];
  if (options?.namespacesOverride) {
    targetNamespaces = options.namespacesOverride;
  } else {
    try {
      targetNamespaces = await adapter.listNamespaces();
    } catch (error) {
      inspectionErrors += 1;
      errorMessages.push(`listNamespaces failed: ${formatLifecycleError(error)}`);
    }
  }

  const riskList: SessionExitNamespaceRisk[] = [];
  const failedNamespaces: string[] = [];
  for (const ns of targetNamespaces) {
    try {
      riskList.push(normalizeNamespaceRisk(await adapter.inspectNamespace(ns)));
    } catch (error) {
      inspectionErrors += 1;
      failedNamespaces.push(ns);
      errorMessages.push(`inspectNamespace(${ns}) failed: ${formatLifecycleError(error)}`);
    }
  }

  let supplemental: SupplementalInspectionResult = { localDrafts: 0, createQueueItems: 0 };
  if (options?.includeSupplemental !== false && adapter.inspectSupplementalDraftsAndCreateQueues) {
    try {
      supplemental = await adapter.inspectSupplementalDraftsAndCreateQueues();
    } catch (error) {
      inspectionErrors += 1;
      errorMessages.push(`inspectSupplemental failed: ${formatLifecycleError(error)}`);
    }
  }

  return buildBlockedInspectionReport(
    nowIsoFrom(adapter),
    gen,
    riskList,
    failedNamespaces,
    supplemental,
    inspectionErrors,
    errorMessages,
    options?.syncError,
  );
}

export async function isolateStandalonePersonalDraftsWithAdapter(
  adapter: PlatformSessionAdapter,
  revokedIdentity: SessionIdentity,
  generation: number,
): Promise<DraftIsolationOutcome> {
  if (!adapter.collectRevocationDraftCandidates) {
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: true,
      isolatedDraftIds: [],
      rejectedCandidateCount: 0,
    };
  }

  let candidates: readonly RevocationDraftCandidate[];
  try {
    candidates = await adapter.collectRevocationDraftCandidates(revokedIdentity);
  } catch (error) {
    const message = formatLifecycleError(error);
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount: 0,
      isolationError: `collectRevocationDraftCandidates failed: ${message}`,
    };
  }

  const nowIso = nowIsoFrom(adapter);
  const eligible: IsolatedOwnerDraft[] = [];
  let rejectedCandidateCount = 0;
  for (const candidate of candidates) {
    if (isEligibleOwnerStandaloneDraft(candidate, revokedIdentity.ownerKey)) {
      eligible.push({
        id: candidate.id,
        ownerKey: revokedIdentity.ownerKey,
        title: candidate.title,
        contentMarkdown: candidate.contentMarkdown,
        updatedAt: candidate.updatedAt,
        isolatedAt: nowIso,
        ...(candidate.spaceId !== undefined ? { spaceId: candidate.spaceId } : {}),
      });
    } else {
      rejectedCandidateCount += 1;
    }
  }

  if (eligible.length === 0) {
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: true,
      isolatedDraftIds: [],
      rejectedCandidateCount,
    };
  }
  if (!adapter.isolateOwnerPersonalDrafts) {
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount,
      isolationError: "No isolateOwnerPersonalDrafts adapter configured",
    };
  }

  try {
    await adapter.isolateOwnerPersonalDrafts({
      ownerKey: revokedIdentity.ownerKey,
      generation,
      drafts: eligible,
    });
    if (adapter.readOwnerIsolatedDrafts) {
      const persisted = await adapter.readOwnerIsolatedDrafts(revokedIdentity.ownerKey);
      const persistedIds = new Set(
        persisted.filter((d) => d.ownerKey === revokedIdentity.ownerKey).map((d) => d.id),
      );
      if (!eligible.every((d) => persistedIds.has(d.id))) {
        return {
          isolatedDraftCount: 0,
          isolatedDraftsVerified: false,
          isolatedDraftIds: [],
          rejectedCandidateCount,
          isolationError: "Owner isolated drafts failed persistence read-back verification",
        };
      }
    }
    return {
      isolatedDraftCount: eligible.length,
      isolatedDraftsVerified: true,
      isolatedDraftIds: eligible.map((d) => d.id),
      rejectedCandidateCount,
    };
  } catch (error) {
    const message = formatLifecycleError(error);
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount,
      isolationError: `isolateOwnerPersonalDrafts failed: ${message}`,
    };
  }
}

/**
 * Pure provenance gate for Task 1.3: only strictly locally authored, unsent standalone personal
 * drafts owned by the current identity qualify for isolated escape recovery on revocation.
 */
export function isEligibleOwnerStandaloneDraft(
  candidate: RevocationDraftCandidate,
  currentOwnerKey: string,
): boolean {
  if (currentOwnerKey.length === 0 || candidate.ownerKey !== currentOwnerKey) return false;
  if (candidate.origin !== "local_standalone") return false;
  if (candidate.derivedFromServerReplica) return false;
  if (candidate.containsCredentials === true || candidate.containsAttachments === true) return false;
  if (typeof candidate.serverEntityId === "string" && candidate.serverEntityId.length > 0) return false;
  if (candidate.baseVersion !== undefined && candidate.baseVersion !== null && candidate.baseVersion > 0) {
    return false;
  }
  return true;
}

interface PreserveOwnerEscapeBundleOutcome {
  readonly capturedNamespaceCount: number;
  readonly serverReplicaDraftCount: number;
  readonly persisted: boolean;
  readonly error?: string | undefined;
}

/**
 * Captures every namespace's outbox/dead-letter/attachment escape bundle plus any unsynced
 * server-replica drafts (emergency article/outline edits, conflict markers) under the revoked
 * owner's isolated key BEFORE the physical namespace wipe runs. Never blocks the wipe itself.
 */
export async function preserveIsolatedOwnerEscapeBundleWithAdapter(
  adapter: PlatformSessionAdapter,
  revokedIdentity: SessionIdentity,
  namespaces: readonly string[],
  generation: number,
): Promise<PreserveOwnerEscapeBundleOutcome> {
  const capturedAt = nowIsoFrom(adapter);
  const ownerKey = revokedIdentity.ownerKey;
  const errors: string[] = [];
  const exportedNamespaces: IsolatedOwnerEscapeBundleNamespace[] = [];
  for (const namespace of namespaces) {
    try {
      const bundle = await adapter.exportEscapeBundle(namespace);
      exportedNamespaces.push({ namespace, bundle });
    } catch (error) {
      errors.push(`exportEscapeBundle(${namespace}) failed: ${formatLifecycleError(error)}`);
    }
  }

  const serverReplicaDrafts: IsolatedOwnerDraft[] = [];
  if (adapter.collectRevocationDraftCandidates) {
    try {
      const candidates = await adapter.collectRevocationDraftCandidates(revokedIdentity);
      for (const candidate of candidates) {
        if (
          candidate.origin !== "server_replica_edit" &&
          candidate.origin !== "server_readonly_replica"
        ) {
          continue;
        }
        if (candidate.containsCredentials === true || candidate.containsAttachments === true) {
          continue;
        }
        if (candidate.ownerKey !== ownerKey) continue;
        if (!candidate.contentMarkdown.trim() && !candidate.title.trim()) continue;
        serverReplicaDrafts.push({
          id: `escape:${candidate.id}`,
          ownerKey,
          title: candidate.title || candidate.id,
          contentMarkdown: candidate.contentMarkdown,
          updatedAt: candidate.updatedAt,
          isolatedAt: capturedAt,
          ...(candidate.spaceId !== undefined ? { spaceId: candidate.spaceId } : {}),
        });
      }
    } catch (error) {
      errors.push(`collectRevocationDraftCandidates failed: ${formatLifecycleError(error)}`);
    }
  }

  const capture: IsolatedOwnerEscapeBundle = {
    ownerKey,
    generation,
    capturedAt,
    namespaces: exportedNamespaces,
    serverReplicaDrafts,
  };
  let persisted = false;
  const hasWork =
    exportedNamespaces.some(
      (entry) =>
        entry.bundle.mutations.length > 0 ||
        entry.bundle.deadLetters.length > 0 ||
        entry.bundle.pendingBlobs.length > 0,
    ) || serverReplicaDrafts.length > 0;
  if (hasWork && adapter.persistIsolatedOwnerEscapeBundle) {
    try {
      await adapter.persistIsolatedOwnerEscapeBundle(capture);
      persisted = true;
    } catch (error) {
      errors.push(`persistIsolatedOwnerEscapeBundle failed: ${formatLifecycleError(error)}`);
    }
  }
  return {
    capturedNamespaceCount: exportedNamespaces.length,
    serverReplicaDraftCount: serverReplicaDrafts.length,
    persisted,
    ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
  };
}

/** Deletes all enumerated namespaces with the physical storage handler and aggregates failures. */
export async function executePhysicalNamespacePurge(
  deleteFn: ((namespace: string) => Promise<void>) | undefined,
  namespaces: readonly string[],
): Promise<PurgeNamespacesOutcome> {
  if (namespaces.length === 0) {
    return { localCleared: true, retryRequired: false, failedNamespaces: [] };
  }
  if (!deleteFn) {
    return {
      localCleared: false,
      retryRequired: true,
      failedNamespaces: [...namespaces],
      localError: "No physical storage purge handler registered",
    };
  }
  const failedNamespaces: string[] = [];
  const errorParts: string[] = [];
  for (const ns of namespaces) {
    try {
      await deleteFn(ns);
    } catch (error) {
      failedNamespaces.push(ns);
      errorParts.push(`${ns}: ${formatLifecycleError(error)}`);
    }
  }
  const localCleared = failedNamespaces.length === 0;
  return {
    localCleared,
    retryRequired: !localCleared,
    failedNamespaces,
    ...(errorParts.length > 0 ? { localError: errorParts.join("; ") } : {}),
  };
}
