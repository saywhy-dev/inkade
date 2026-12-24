import { sha256Hex } from "@inkade/core";
import {
  ignoreExpectedError,
  isPlainRecordPure,
  type LocalCodecParseFailureReason,
} from "@inkade/core/worker-safe";
import type {
  IsolatedOwnerDraft,
  RevocationDraftCandidate,
  SessionIdentity,
} from "@inkade/client-runtime/controllers";
import {
  listAllPendingNewDocOfflineQueueItems,
  OFFLINE_CREATE_QUEUE_PREFIX,
} from "../../features/shell/new-doc-offline-queue.ts";
import { parseDraftStorageScope } from "../../features/shell/unload-draft/article-storage.ts";
import { readCachedSessionSnapshot } from "../session-snapshot.ts";
import { readStorageRaw } from "../storage.ts";

const NEW_DOC_DRAFT_PREFIX = "inkade:new-doc-draft:v1:";
const DOC_EMERGENCY_DRAFT_PREFIX = "inkade:doc-emergency-draft:v1:";
const DOC_EMERGENCY_CONFLICT_PREFIX = "inkade:doc-emergency-conflict:v1:";
const OUTLINE_EMERGENCY_OPS_PREFIX = "inkade:outline-emergency-ops:v1:";
const INBOX_BINDING_PREFIX = "inkade:inbox:binding-";
const QC_DRAFT_STORAGE_KEY = "inkade:quick-capture-draft:v1";
const QC_DRAFT_STORAGE_PREFIX = "inkade:quick-capture-draft:v1:";
export const QC_OFFLINE_QUEUE_PREFIX = "inkade:qc-offline-queue";

export type WebRevocationDraftKind =
  | "new_doc"
  | "quick_capture"
  | "emergency_draft"
  | "conflict_marker"
  | "qc_queue"
  | "offline_create_queue";

export interface WebRevocationDraftDiagnostic {
  readonly key: string;
  readonly kind: WebRevocationDraftKind;
  readonly reason: LocalCodecParseFailureReason;
  readonly detail: string;
  readonly raw: string | null;
}

export interface WebRevocationDraftInspection {
  readonly candidates: RevocationDraftCandidate[];
  readonly diagnostics: readonly WebRevocationDraftDiagnostic[];
}

function splitScopeAndKey(rest: string): { readonly scope: string; readonly tail: string } {
  const idx = rest.lastIndexOf(":");
  if (idx <= 0) return { scope: "default", tail: rest };
  return { scope: rest.slice(0, idx), tail: rest.slice(idx + 1) };
}

function inferDraftOwnerKey(scope: string, activeIdentity: SessionIdentity): string {
  // Always unwrap composite `(baseUrl, workspaceId)` scopes before reading the origin-keyed
  // session snapshot so multi-workspace drafts resolve their auth binding reliably.
  const { baseUrl } = parseDraftStorageScope(scope);
  const snapshot = typeof window !== "undefined" ? readCachedSessionSnapshot(baseUrl) : null;
  if (snapshot?.authBinding?.mode === "cookie" && snapshot.authBinding.principalHint) {
    return `cookie:${snapshot.authBinding.principalHint}`;
  }
  if (snapshot?.authBinding?.mode === "local-auto") {
    return `local:${snapshot.whoami.workspaceId}`;
  }
  if (snapshot?.authBinding?.mode === "token" && snapshot.authBinding.tokenHash) {
    return `tok:${snapshot.authBinding.tokenHash}`;
  }
  return activeIdentity.ownerKey;
}

export interface WebCorruptStorageDiagnostic {
  readonly key: string;
  readonly reason: LocalCodecParseFailureReason;
  readonly detail: string;
  readonly raw: string | null;
}

export interface WebIsolatedOwnerDraftsInspection {
  readonly status: "missing" | "ok" | "partial_corrupt" | "corrupt";
  readonly drafts: IsolatedOwnerDraft[];
  readonly diagnostics: readonly WebCorruptStorageDiagnostic[];
}

export interface WebOwnerEscapeBundleInspection {
  readonly status: "missing" | "ok" | "partial_corrupt" | "corrupt";
  readonly bundle: import("@inkade/client-runtime/controllers").IsolatedOwnerEscapeBundle | null;
  readonly diagnostics: readonly WebCorruptStorageDiagnostic[];
}

export type RawJsonParseResult =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly value: unknown; readonly raw: string }
  | { readonly status: "corrupt"; readonly diagnostic: WebCorruptStorageDiagnostic };

export function parseStorageRawJson(
  storage: Storage,
  key: string,
  label: string,
): RawJsonParseResult {
  const raw = readStorageRaw(storage, key);
  if (raw === null || raw.length === 0) return { status: "missing" };
  try {
    return { status: "ok", value: JSON.parse(raw) as unknown, raw };
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
    return {
      status: "corrupt",
      diagnostic: {
        key,
        reason: "invalid_json",
        detail: `${label}: ${error instanceof Error ? error.message : String(error)}`,
        raw,
      },
    };
  }
}

export function parseIsolatedOwnerDraftItem(
  item: unknown,
  ownerKey: string,
  key: string,
  index: number,
  label: string,
  raw: string,
):
  | { readonly ok: true; readonly draft: IsolatedOwnerDraft }
  | { readonly ok: false; readonly diagnostic: WebCorruptStorageDiagnostic } {
  if (!isPlainRecordPure(item)) {
    return {
      ok: false,
      diagnostic: { key, reason: "invalid_shape", detail: `${label}[${index}]: expected object`, raw },
    };
  }
  if (
    typeof item.id !== "string" ||
    item.ownerKey !== ownerKey ||
    typeof item.title !== "string" ||
    typeof item.contentMarkdown !== "string"
  ) {
    return {
      ok: false,
      diagnostic: {
        key,
        reason: "invalid_field",
        detail: `${label}[${index}]: invalid id, ownerKey, title, or contentMarkdown`,
        raw,
      },
    };
  }
  return {
    ok: true,
    draft: {
      id: item.id,
      ownerKey: item.ownerKey,
      title: item.title,
      contentMarkdown: item.contentMarkdown,
      updatedAt: readIsoTimestamp(item.updatedAt),
      isolatedAt: readIsoTimestamp(item.isolatedAt),
      ...(typeof item.spaceId === "string" ? { spaceId: item.spaceId } : {}),
    },
  };
}

function readOptionalString(record: Readonly<Record<string, unknown>>, field: string): string | undefined {
  const value = record[field];
  return typeof value === "string" ? value : undefined;
}

function readStringOrEmpty(record: Readonly<Record<string, unknown>>, field: string): string {
  const value = record[field];
  return typeof value === "string" ? value : "";
}

function readOptionalFiniteNumber(
  record: Readonly<Record<string, unknown>>,
  field: string,
): number | undefined {
  const value = record[field];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readTrimmedOwnerKey(parsed: Readonly<Record<string, unknown>>): string | undefined {
  const value = parsed.ownerKey;
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readIsoTimestamp(value: unknown): string {
  return typeof value === "string" ? value : new Date().toISOString();
}

function recordCandidateDiagnostic(
  diagnostics: WebRevocationDraftDiagnostic[],
  diagnostic: WebRevocationDraftDiagnostic,
): void {
  diagnostics.push(diagnostic);
  console.warn("[web-session-fence] corrupt revocation draft retained", {
    key: diagnostic.key,
    kind: diagnostic.kind,
    reason: diagnostic.reason,
    detail: diagnostic.detail,
  });
}

function readStoredJsonOrDiagnose(
  storage: Storage,
  key: string,
  kind: WebRevocationDraftKind,
  diagnostics: WebRevocationDraftDiagnostic[],
): { readonly parsed: unknown; readonly raw: string } | null {
  const res = parseStorageRawJson(storage, key, kind);
  if (res.status === "missing") return null;
  if (res.status === "corrupt") {
    recordCandidateDiagnostic(diagnostics, {
      key,
      kind,
      reason: res.diagnostic.reason,
      detail: res.diagnostic.detail,
      raw: res.diagnostic.raw,
    });
    return null;
  }
  return { parsed: res.value, raw: res.raw };
}

export function mergeIsolatedDraftsPreservingCorruptRaw(params: {
  readonly key: string;
  readonly ownerKey: string;
  readonly incoming: readonly IsolatedOwnerDraft[];
  readonly readRaw: (key: string) => string | null;
  readonly writeRaw: (key: string, value: string) => void;
}): void {
  const validIncoming = params.incoming.filter((draft) => draft.ownerKey === params.ownerKey);
  if (validIncoming.length === 0) return;

  const existingRaw = params.readRaw(params.key);
  if (existingRaw === null || existingRaw.length === 0) {
    params.writeRaw(params.key, JSON.stringify(validIncoming));
    return;
  }

  let parsed: unknown;
  let parsedOk = false;
  try {
    parsed = JSON.parse(existingRaw) as unknown;
    parsedOk = Array.isArray(parsed);
  } catch (error) {
    ignoreExpectedError(error, "parse_invalid");
  }

  if (parsedOk && Array.isArray(parsed)) {
    const incomingById = new Map<string, IsolatedOwnerDraft>(
      validIncoming.map((draft) => [draft.id, draft]),
    );
    const merged: unknown[] = [];
    const replacedIds = new Set<string>();
    for (const item of parsed) {
      if (
        isPlainRecordPure(item) &&
        typeof item.id === "string" &&
        item.ownerKey === params.ownerKey &&
        typeof item.title === "string" &&
        typeof item.contentMarkdown === "string" &&
        incomingById.has(item.id)
      ) {
        const replacement = incomingById.get(item.id);
        if (replacement) {
          merged.push(replacement);
          replacedIds.add(item.id);
        } else {
          merged.push(item);
        }
      } else {
        // Keep corrupt or unrelated entries verbatim so no bytes are lost on write.
        merged.push(item);
      }
    }
    for (const draft of validIncoming) {
      if (!replacedIds.has(draft.id)) merged.push(draft);
    }
    params.writeRaw(params.key, JSON.stringify(merged));
    return;
  }

  const hash = sha256Hex(existingRaw).slice(0, 12);
  const backupKey = `${params.key}:corrupt-raw:${hash}`;
  if (params.readRaw(backupKey) !== existingRaw) {
    params.writeRaw(backupKey, existingRaw);
  }
  const nowIso = new Date().toISOString();
  const recoveryEntry: IsolatedOwnerDraft = {
    id: `corrupt-raw:${hash}`,
    ownerKey: params.ownerKey,
    title: "corrupt-isolated-drafts",
    contentMarkdown: existingRaw,
    updatedAt: nowIso,
    isolatedAt: nowIso,
  };
  params.writeRaw(params.key, JSON.stringify([recoveryEntry, ...validIncoming]));
}

type StoredObjectResult =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly value: Record<string, unknown>; readonly raw: string }
  | { readonly status: "corrupt"; readonly diagnostic: WebRevocationDraftDiagnostic };

type StoredArrayResult =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly items: unknown[]; readonly raw: string }
  | { readonly status: "corrupt"; readonly diagnostic: WebRevocationDraftDiagnostic };

function readStoredObjectOrDiagnose(
  storage: Storage,
  key: string,
  kind: WebRevocationDraftKind,
  diagnostics: WebRevocationDraftDiagnostic[],
): StoredObjectResult {
  const res = readStoredJsonOrDiagnose(storage, key, kind, diagnostics);
  if (!res) {
    const last = diagnostics[diagnostics.length - 1];
    if (last && last.key === key && last.kind === kind) {
      return { status: "corrupt", diagnostic: last };
    }
    return { status: "missing" };
  }
  if (!isPlainRecordPure(res.parsed)) {
    const diagnostic: WebRevocationDraftDiagnostic = {
      key,
      kind,
      reason: "invalid_shape",
      detail: `${kind}: expected JSON object`,
      raw: res.raw,
    };
    recordCandidateDiagnostic(diagnostics, diagnostic);
    return { status: "corrupt", diagnostic };
  }
  return { status: "ok", value: res.parsed, raw: res.raw };
}

function readStoredArrayOrDiagnose(
  storage: Storage,
  key: string,
  kind: WebRevocationDraftKind,
  diagnostics: WebRevocationDraftDiagnostic[],
): StoredArrayResult {
  const res = readStoredJsonOrDiagnose(storage, key, kind, diagnostics);
  if (!res) {
    const last = diagnostics[diagnostics.length - 1];
    if (last && last.key === key && last.kind === kind) {
      return { status: "corrupt", diagnostic: last };
    }
    return { status: "missing" };
  }
  if (!Array.isArray(res.parsed)) {
    const diagnostic: WebRevocationDraftDiagnostic = {
      key,
      kind,
      reason: "invalid_shape",
      detail: `${kind}: expected JSON array`,
      raw: res.raw,
    };
    recordCandidateDiagnostic(diagnostics, diagnostic);
    return { status: "corrupt", diagnostic };
  }
  return { status: "ok", items: res.parsed, raw: res.raw };
}

function buildRevocationCandidate(fields: {
  readonly id: string;
  readonly ownerKey: string;
  readonly origin: RevocationDraftCandidate["origin"];
  readonly derivedFromServerReplica: boolean;
  readonly serverEntityId: string | null;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly updatedAt: unknown;
  readonly baseVersion?: number | undefined;
  readonly spaceId?: string | undefined;
}): RevocationDraftCandidate {
  return {
    id: fields.id,
    ownerKey: fields.ownerKey,
    origin: fields.origin,
    derivedFromServerReplica: fields.derivedFromServerReplica,
    serverEntityId: fields.serverEntityId,
    ...(fields.baseVersion !== undefined ? { baseVersion: fields.baseVersion } : {}),
    containsCredentials: false,
    containsAttachments: false,
    title: fields.title,
    contentMarkdown: fields.contentMarkdown,
    updatedAt: readIsoTimestamp(fields.updatedAt),
    ...(fields.spaceId !== undefined ? { spaceId: fields.spaceId } : {}),
  };
}

function collectOfflineQueueDraftCandidates(
  candidates: RevocationDraftCandidate[],
  seenDraftKeys: Set<string>,
): void {
  for (const entry of listAllPendingNewDocOfflineQueueItems()) {
    const draftKey = entry.draftKey;
    seenDraftKeys.add(`${entry.workspaceScope}:${draftKey}`);
    candidates.push(
      buildRevocationCandidate({
        id: `queue:${draftKey}`,
        ownerKey: entry.item.ownerScope ?? "",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        serverEntityId: null,
        title: entry.item.input.title ?? draftKey,
        contentMarkdown: entry.item.input.contentMarkdown ?? "",
        updatedAt: entry.item.queuedAt,
        spaceId: entry.item.input.spaceId,
      }),
    );
  }
}

function readNewDocDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  seenDraftKeys: Set<string>,
  diagnostics: WebRevocationDraftDiagnostic[],
): RevocationDraftCandidate | null {
  const rest = key.slice(NEW_DOC_DRAFT_PREFIX.length);
  const { scope, tail: draftKey } = splitScopeAndKey(rest);
  const { workspaceId } = parseDraftStorageScope(scope);
  const candidateId = workspaceId ? `draft:${workspaceId}:${draftKey}` : `draft:${draftKey}`;
  if (seenDraftKeys.has(`${scope}:${draftKey}`)) return null;
  const objRes = readStoredObjectOrDiagnose(storage, key, "new_doc", diagnostics);
  if (objRes.status === "missing") return null;
  if (objRes.status === "corrupt") {
    if (objRes.diagnostic.raw === null || objRes.diagnostic.raw.length === 0) return null;
    return buildRevocationCandidate({
      id: candidateId,
      ownerKey: inferDraftOwnerKey(scope, identity),
      origin: "local_standalone",
      derivedFromServerReplica: false,
      serverEntityId: null,
      title: `${draftKey} (corrupt:${objRes.diagnostic.reason})`,
      contentMarkdown: objRes.diagnostic.raw,
      updatedAt: undefined,
    });
  }
  const parsed = objRes.value;
  const contentMarkdown = readStringOrEmpty(parsed, "contentMarkdown");
  const title = readStringOrEmpty(parsed, "title");
  if (!contentMarkdown.trim() && !title.trim()) return null;
  return buildRevocationCandidate({
    id: candidateId,
    ownerKey: readTrimmedOwnerKey(parsed) ?? inferDraftOwnerKey(scope, identity),
    origin: "local_standalone",
    derivedFromServerReplica: false,
    serverEntityId: null,
    title,
    contentMarkdown,
    updatedAt: parsed.updatedAt,
    spaceId: readOptionalString(parsed, "spaceId"),
  });
}

function readQuickCaptureDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  diagnostics: WebRevocationDraftDiagnostic[],
): RevocationDraftCandidate | null {
  const workspaceSuffix = key.startsWith(QC_DRAFT_STORAGE_PREFIX)
    ? key.slice(QC_DRAFT_STORAGE_PREFIX.length)
    : "";
  const candidateId = workspaceSuffix
    ? `quick-capture-draft:${workspaceSuffix}`
    : "quick-capture-draft";
  const objRes = readStoredObjectOrDiagnose(storage, key, "quick_capture", diagnostics);
  if (objRes.status === "missing") return null;
  if (objRes.status === "corrupt") {
    if (objRes.diagnostic.raw === null || objRes.diagnostic.raw.length === 0) return null;
    return buildRevocationCandidate({
      id: candidateId,
      ownerKey: identity.ownerKey,
      origin: "local_standalone",
      derivedFromServerReplica: false,
      serverEntityId: null,
      title: `${candidateId} (corrupt:${objRes.diagnostic.reason})`,
      contentMarkdown: objRes.diagnostic.raw,
      updatedAt: undefined,
    });
  }
  const parsed = objRes.value;
  const contentMarkdown = readStringOrEmpty(parsed, "text");
  const title = readStringOrEmpty(parsed, "title");
  if (!contentMarkdown.trim() && !title.trim()) return null;
  return buildRevocationCandidate({
    id: candidateId,
    ownerKey: readTrimmedOwnerKey(parsed) ?? identity.ownerKey,
    origin: "local_standalone",
    derivedFromServerReplica: false,
    serverEntityId: null,
    title,
    contentMarkdown,
    updatedAt: parsed.updatedAt,
  });
}

function readEmergencyDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  prefix: string,
  diagnostics: WebRevocationDraftDiagnostic[],
): RevocationDraftCandidate {
  const { scope, tail: docId } = splitScopeAndKey(key.slice(prefix.length));
  const { workspaceId } = parseDraftStorageScope(scope);
  const candidateId = workspaceId ? `server-edit:${workspaceId}:${docId}` : `server-edit:${docId}`;
  const objRes = readStoredObjectOrDiagnose(storage, key, "emergency_draft", diagnostics);
  if (objRes.status === "corrupt") {
    return buildRevocationCandidate({
      id: candidateId,
      ownerKey: inferDraftOwnerKey(scope, identity),
      origin: "server_replica_edit",
      derivedFromServerReplica: true,
      serverEntityId: docId,
      title: `${docId} (corrupt:${objRes.diagnostic.reason})`,
      contentMarkdown: objRes.diagnostic.raw === null ? "" : objRes.diagnostic.raw,
      updatedAt: undefined,
    });
  }
  const parsed = objRes.status === "ok" ? objRes.value : null;
  const contentMarkdown = parsed
    ? readOptionalString(parsed, "contentMarkdown") ??
      (Array.isArray(parsed.operations) ? JSON.stringify(parsed.operations) : "")
    : "";
  return buildRevocationCandidate({
    id: candidateId,
    ownerKey: (parsed ? readTrimmedOwnerKey(parsed) : undefined) ?? inferDraftOwnerKey(scope, identity),
    origin: "server_replica_edit",
    derivedFromServerReplica: true,
    serverEntityId: docId,
    baseVersion: parsed ? readOptionalFiniteNumber(parsed, "baseVersion") : undefined,
    title: docId,
    contentMarkdown,
    updatedAt: parsed?.updatedAt,
  });
}

function readConflictMarkerCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  diagnostics: WebRevocationDraftDiagnostic[],
): RevocationDraftCandidate | null {
  const { scope, tail: docId } = splitScopeAndKey(key.slice(DOC_EMERGENCY_CONFLICT_PREFIX.length));
  const { workspaceId } = parseDraftStorageScope(scope);
  const candidateId = workspaceId ? `conflict:${workspaceId}:${docId}` : `conflict:${docId}`;
  const objRes = readStoredObjectOrDiagnose(storage, key, "conflict_marker", diagnostics);
  if (objRes.status === "missing") return null;
  if (objRes.status === "corrupt") {
    if (objRes.diagnostic.raw === null || objRes.diagnostic.raw.length === 0) return null;
    return buildRevocationCandidate({
      id: candidateId,
      ownerKey: inferDraftOwnerKey(scope, identity),
      origin: "server_replica_edit",
      derivedFromServerReplica: true,
      serverEntityId: docId,
      title: `${docId} (corrupt:${objRes.diagnostic.reason})`,
      contentMarkdown: objRes.diagnostic.raw,
      updatedAt: undefined,
    });
  }
  const parsed = objRes.value;
  const serverDoc = isPlainRecordPure(parsed.serverDoc) ? parsed.serverDoc : null;
  return buildRevocationCandidate({
    id: candidateId,
    ownerKey: readTrimmedOwnerKey(parsed) ?? inferDraftOwnerKey(scope, identity),
    origin: "server_replica_edit",
    derivedFromServerReplica: true,
    serverEntityId: docId,
    baseVersion: readOptionalFiniteNumber(parsed, "baseVersion"),
    title: (serverDoc ? readOptionalString(serverDoc, "title") : undefined) ?? docId,
    contentMarkdown: serverDoc ? readStringOrEmpty(serverDoc, "contentMarkdown") : "",
    updatedAt: parsed.updatedAt,
  });
}

function collectQcQueueDraftCandidates(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  candidates: RevocationDraftCandidate[],
  diagnostics: WebRevocationDraftDiagnostic[],
): void {
  const arrayRes = readStoredArrayOrDiagnose(storage, key, "qc_queue", diagnostics);
  if (arrayRes.status === "missing") return;
  if (arrayRes.status === "corrupt") {
    if (arrayRes.diagnostic.raw !== null && arrayRes.diagnostic.raw.length > 0) {
      candidates.push(
        buildRevocationCandidate({
          id: "qc-queue:corrupt",
          ownerKey: identity.ownerKey,
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: null,
          title: `qc-queue (corrupt:${arrayRes.diagnostic.reason})`,
          contentMarkdown: arrayRes.diagnostic.raw,
          updatedAt: undefined,
        }),
      );
    }
    return;
  }
  arrayRes.items.forEach((rawItem, index) => {
    if (!isPlainRecordPure(rawItem)) {
      recordCandidateDiagnostic(diagnostics, {
        key,
        kind: "qc_queue",
        reason: "invalid_shape",
        detail: `qc_queue[${index}]: expected JSON object`,
        raw: arrayRes.raw,
      });
      candidates.push(
        buildRevocationCandidate({
          id: `qc-queue:${index}`,
          ownerKey: identity.ownerKey,
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: null,
          title: `qc-queue:${index} (corrupt:invalid_shape)`,
          contentMarkdown: JSON.stringify(rawItem) ?? String(rawItem),
          updatedAt: undefined,
        }),
      );
      return;
    }
    const title = readStringOrEmpty(rawItem, "title");
    const contentMarkdown =
      readOptionalString(rawItem, "text") ?? readStringOrEmpty(rawItem, "contentMarkdown");
    if (!title.trim() && !contentMarkdown.trim()) return;
    candidates.push(
      buildRevocationCandidate({
        id: `qc-queue:${index}`,
        ownerKey: identity.ownerKey,
        origin: "local_standalone",
        derivedFromServerReplica: false,
        serverEntityId: null,
        title,
        contentMarkdown,
        updatedAt: rawItem.queuedAt,
      }),
    );
  });
}

function serializeRawQueueItem(item: unknown): string {
  const json = JSON.stringify(item);
  return typeof json === "string" ? json : String(item);
}

function isValidQueuedCreateItem(value: unknown): boolean {
  return (
    isPlainRecordPure(value) &&
    value.kind === "create_document" &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    isPlainRecordPure(value.input) &&
    typeof value.input.spaceId === "string" &&
    value.input.spaceId.length > 0
  );
}

function collectCorruptOfflineCreateQueueCandidates(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  candidates: RevocationDraftCandidate[],
  diagnostics: WebRevocationDraftDiagnostic[],
): void {
  const scope = key.slice(OFFLINE_CREATE_QUEUE_PREFIX.length);
  const arrayRes = readStoredArrayOrDiagnose(storage, key, "offline_create_queue", diagnostics);
  if (arrayRes.status === "missing") return;
  if (arrayRes.status === "corrupt") {
    if (arrayRes.diagnostic.raw !== null && arrayRes.diagnostic.raw.length > 0) {
      candidates.push(
        buildRevocationCandidate({
          id: `queue-corrupt:${scope}`,
          ownerKey: identity.ownerKey,
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: null,
          title: `${scope} (corrupt:${arrayRes.diagnostic.reason})`,
          contentMarkdown: arrayRes.diagnostic.raw,
          updatedAt: undefined,
        }),
      );
    }
    return;
  }
  arrayRes.items.forEach((rawItem, index) => {
    if (isValidQueuedCreateItem(rawItem)) return;
    recordCandidateDiagnostic(diagnostics, {
      key,
      kind: "offline_create_queue",
      reason: "invalid_shape",
      detail: `offline_create_queue[${index}]: malformed queue entry`,
      raw: arrayRes.raw,
    });
    candidates.push(
      buildRevocationCandidate({
        id: `queue-corrupt:${scope}:${index}`,
        ownerKey: identity.ownerKey,
        origin: "local_standalone",
        derivedFromServerReplica: false,
        serverEntityId: null,
        title: `${scope}:${index} (corrupt:invalid_shape)`,
        contentMarkdown: serializeRawQueueItem(rawItem),
        updatedAt: undefined,
      }),
    );
  });
}

function collectStorageKeyDraftCandidate(
  storage: Storage,
  key: string,
  identity: SessionIdentity,
  seenDraftKeys: Set<string>,
  diagnostics: WebRevocationDraftDiagnostic[],
): readonly RevocationDraftCandidate[] {
  if (key.startsWith(NEW_DOC_DRAFT_PREFIX)) {
    const candidate = readNewDocDraftCandidate(storage, key, identity, seenDraftKeys, diagnostics);
    return candidate ? [candidate] : [];
  }
  if (key === QC_DRAFT_STORAGE_KEY || key.startsWith(QC_DRAFT_STORAGE_PREFIX)) {
    const candidate = readQuickCaptureDraftCandidate(storage, key, identity, diagnostics);
    return candidate ? [candidate] : [];
  }
  if (key.startsWith(DOC_EMERGENCY_DRAFT_PREFIX)) {
    return [
      readEmergencyDraftCandidate(storage, key, identity, DOC_EMERGENCY_DRAFT_PREFIX, diagnostics),
    ];
  }
  if (key.startsWith(OUTLINE_EMERGENCY_OPS_PREFIX)) {
    return [
      readEmergencyDraftCandidate(storage, key, identity, OUTLINE_EMERGENCY_OPS_PREFIX, diagnostics),
    ];
  }
  if (key.startsWith(DOC_EMERGENCY_CONFLICT_PREFIX)) {
    const candidate = readConflictMarkerCandidate(storage, key, identity, diagnostics);
    return candidate ? [candidate] : [];
  }
  if (key.startsWith(QC_OFFLINE_QUEUE_PREFIX)) {
    const queued: RevocationDraftCandidate[] = [];
    collectQcQueueDraftCandidates(storage, key, identity, queued, diagnostics);
    return queued;
  }
  if (key.startsWith(OFFLINE_CREATE_QUEUE_PREFIX)) {
    const corruptQueued: RevocationDraftCandidate[] = [];
    collectCorruptOfflineCreateQueueCandidates(storage, key, identity, corruptQueued, diagnostics);
    return corruptQueued;
  }
  if (key.startsWith(INBOX_BINDING_PREFIX)) {
    return [
      {
        id: `att:${key}`,
        ownerKey: identity.ownerKey,
        origin: "cached_attachment",
        derivedFromServerReplica: true,
        containsCredentials: false,
        containsAttachments: true,
        title: key,
        contentMarkdown: "",
        updatedAt: new Date().toISOString(),
      },
    ];
  }
  return [];
}

export function inspectWebRevocationDraftCandidates(
  identity: SessionIdentity,
): WebRevocationDraftInspection {
  if (typeof window === "undefined") {
    return { candidates: [], diagnostics: [] };
  }
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch (error) {
    console.warn("[web-session-fence] unable to collect revocation drafts", error);
    return { candidates: [], diagnostics: [] };
  }

  const candidates: RevocationDraftCandidate[] = [];
  const diagnostics: WebRevocationDraftDiagnostic[] = [];
  const seenDraftKeys = new Set<string>();
  collectOfflineQueueDraftCandidates(candidates, seenDraftKeys);

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    candidates.push(
      ...collectStorageKeyDraftCandidate(storage, key, identity, seenDraftKeys, diagnostics),
    );
  }
  return { candidates, diagnostics };
}

export function collectWebRevocationDraftCandidates(
  identity: SessionIdentity,
): RevocationDraftCandidate[] {
  return inspectWebRevocationDraftCandidates(identity).candidates;
}

