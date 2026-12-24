import {
  AUDIT_PRINCIPAL_KINDS,
  normalizeBaseUrl,
  sha256Hex,
  SYNC_MUTATION_STATUSES,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentRecord,
  type LocalFirstMutationSettlementStatus,
  type OutlineNode,
} from "@inkade/core";
import type { MobileHostToCanvasMessage } from "@inkade/core/pure";
import {
  ignoreExpectedError,
  parseMobileCrashDraftEnvelope,
  type LocalCodecParseFailureReason,
} from "@inkade/core/worker-safe";
import type { ActiveEditorRebaseHandler } from "@inkade/client-runtime";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import {
  buildMobileCrashDraftKvKey,
  getMobileDraftSafetyController,
} from "../storage/draft-safety-store.ts";
import { readKvString, removeKvKey, writeKvStringStrict } from "../storage/kv.ts";
import { isLocalVaultId } from "../storage/local-vault-id.ts";
import { useAppStore } from "../store/app-store.ts";
import { toMobileCanvasDocumentUpdateMessage } from "./editor-canvas-mappers.ts";

export const CRASH_DRAFT_KEY_PREFIX = "inkade.mobile.crashDraft:" as const;
const DEFAULT_CRASH_DRAFT_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 7;

export interface CrashDraftPreviewDiff {
  readonly addedCount: number;
  readonly removedCount: number;
  readonly addedLines: readonly string[];
  readonly removedLines: readonly string[];
  readonly snippet: string;
}

const MAX_PREVIEW_LINES_PER_SIDE = 3;
const MAX_PREVIEW_SNIPPET_CHARS = 160;

/**
 * Computes a compact, side-effect-free line diff summary so users can inspect a crash draft
 * before explicitly choosing to restore or discard it.
 */
export function buildCrashDraftPreviewDiff(
  currentMarkdown: string,
  draftMarkdown: string,
): CrashDraftPreviewDiff {
  const splitLines = (value: string): string[] =>
    value
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  const currentLines = splitLines(currentMarkdown);
  const draftLines = splitLines(draftMarkdown);
  const currentCounts = new Map<string, number>();
  for (const line of currentLines) {
    currentCounts.set(line, (currentCounts.get(line) ?? 0) + 1);
  }
  const addedAll: string[] = [];
  for (const line of draftLines) {
    const remaining = currentCounts.get(line) ?? 0;
    if (remaining > 0) {
      currentCounts.set(line, remaining - 1);
    } else {
      addedAll.push(line);
    }
  }
  const draftCounts = new Map<string, number>();
  for (const line of draftLines) {
    draftCounts.set(line, (draftCounts.get(line) ?? 0) + 1);
  }
  const removedAll: string[] = [];
  for (const line of currentLines) {
    const remaining = draftCounts.get(line) ?? 0;
    if (remaining > 0) {
      draftCounts.set(line, remaining - 1);
    } else {
      removedAll.push(line);
    }
  }
  const rawSnippet = (addedAll[0] ?? draftLines[0] ?? "").trim();
  const snippet =
    rawSnippet.length > MAX_PREVIEW_SNIPPET_CHARS
      ? `${rawSnippet.slice(0, MAX_PREVIEW_SNIPPET_CHARS - 1)}…`
      : rawSnippet;
  return {
    addedCount: addedAll.length,
    removedCount: removedAll.length,
    addedLines: addedAll.slice(0, MAX_PREVIEW_LINES_PER_SIDE),
    removedLines: removedAll.slice(0, MAX_PREVIEW_LINES_PER_SIDE),
    snippet,
  };
}

export interface MobileCrashDraft {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
  readonly updatedAt: number;
  readonly ownerKey?: string | undefined;
}

export interface CrashDraftKvAdapter {
  readonly read: (key: string) => string | null;
  readonly write: (key: string, value: string) => void;
  readonly remove: (key: string) => void;
}

export interface CorruptCrashDraftDiagnostic {
  readonly key: string;
  readonly docId: string;
  readonly reason: LocalCodecParseFailureReason;
  readonly detail: string;
  readonly raw: string;
}

export type CrashDraftInspection =
  | { readonly status: "missing" }
  | { readonly status: "expired"; readonly draft: MobileCrashDraft }
  | { readonly status: "ok"; readonly draft: MobileCrashDraft }
  | ({ readonly status: "corrupt" } & CorruptCrashDraftDiagnostic);

export interface ReadCrashDraftOptions {
  readonly ownerKey?: string | undefined;
  readonly maxAgeMs?: number | undefined;
  readonly now?: number | undefined;
  readonly kv?: CrashDraftKvAdapter | undefined;
  readonly onCorrupt?: ((diagnostic: CorruptCrashDraftDiagnostic) => void) | undefined;
}

const DEFAULT_KV_ADAPTER: CrashDraftKvAdapter = {
  read: readKvString,
  write: writeKvStringStrict,
  remove: removeKvKey,
};

/**
 * Resolves the canonical owner key for the active mobile session: `local::<vaultId>` for a
 * standalone local vault, otherwise the connected `endpoint::principal`. Returns `undefined`
 * when the session identity is not valid so callers fail closed instead of sharing drafts.
 */
export function resolveMobileCrashDraftOwnerKey(): string | undefined {
  const state = useAppStore.getState();
  if (state.sessionMode === "local_only") {
    const vaultId = state.activeLocalVaultId;
    if (!vaultId || !isLocalVaultId(vaultId)) return undefined;
    return `local::${vaultId}`;
  }
  const conn = state.connection;
  if (conn.status !== "connected") return undefined;
  const endpoint = normalizeBaseUrl(conn.baseUrl);
  const accountId =
    conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  return `${endpoint}::${accountId}`;
}

export function buildCrashDraftKey(docId: string, ownerKey: string): string {
  return buildMobileCrashDraftKvKey(docId, ownerKey);
}

/**
 * Selects the crash draft that must be persisted for a document, preferring the newest known
 * draft markdown over a throttled pending snapshot so the last autosave window is never lost.
 */
export interface CrashDraftSnapshotInput {
  readonly documentId: string | null | undefined;
  readonly documentMarkdown: string;
  readonly baseVersion: number;
  readonly latestDraftMarkdown: string | null | undefined;
  readonly pendingDraft?:
    | {
        readonly docId: string;
        readonly baseVersion: number;
        readonly markdown: string;
      }
    | null
    | undefined;
  readonly isDirty: boolean;
  readonly updatedAt: number;
}

export function resolveCrashDraftSnapshot(
  input: CrashDraftSnapshotInput,
): MobileCrashDraft | null {
  const pending = input.pendingDraft ?? null;
  const activeDocId = (input.documentId ?? "").trim();
  const updatedAt = Math.max(1, Math.floor(input.updatedAt));

  // A pending snapshot that belongs to another document (document switch / rapid back) is the
  // only record of that document's unsaved text, so persist it verbatim.
  if (pending && (activeDocId.length === 0 || pending.docId.trim() !== activeDocId)) {
    return {
      docId: pending.docId.trim(),
      baseVersion: pending.baseVersion,
      markdown: pending.markdown,
      updatedAt,
    };
  }

  const latestMarkdown = input.latestDraftMarkdown ?? pending?.markdown ?? null;
  if (!activeDocId || latestMarkdown === null) return null;
  if (!input.isDirty && pending === null) return null;
  if (latestMarkdown === input.documentMarkdown && pending === null) return null;

  return {
    docId: activeDocId,
    baseVersion: pending?.baseVersion ?? input.baseVersion,
    markdown: latestMarkdown,
    updatedAt,
  };
}

/**
 * Persists a dirty document draft snapshot into an owner-isolated SQLite KV key and keeps the
 * active `DraftSafetyController` in sync so abrupt app kills or crashes never leak across accounts.
 */
export function saveCrashDraft(
  draft: MobileCrashDraft & { readonly ownerKey: string },
  kv: CrashDraftKvAdapter = DEFAULT_KV_ADAPTER,
): void {
  const cleanDocId = draft.docId.trim();
  const cleanOwnerKey = draft.ownerKey.trim();
  if (!cleanOwnerKey) {
    throw new Error("Refusing to persist crash draft without non-empty ownerKey");
  }
  if (!cleanDocId || !Number.isFinite(draft.baseVersion) || !Number.isFinite(draft.updatedAt)) {
    return;
  }
  const normalizedBaseVersion = Math.max(0, Math.floor(draft.baseVersion));
  const normalizedUpdatedAt = Math.max(1, Math.floor(draft.updatedAt));
  const isStandaloneLocal = cleanDocId.startsWith("tmp_") || cleanOwnerKey.startsWith("local::");
  const normalizedEnvelope = {
    docId: cleanDocId,
    baseVersion: normalizedBaseVersion,
    markdown: draft.markdown,
    updatedAt: normalizedUpdatedAt,
    ownerKey: cleanOwnerKey,
    origin: isStandaloneLocal ? ("local_standalone" as const) : ("server_replica_edit" as const),
    derivedFromServerReplica: !isStandaloneLocal,
    serverEntityId: isStandaloneLocal ? null : cleanDocId,
  };
  kv.write(buildCrashDraftKey(cleanDocId, cleanOwnerKey), JSON.stringify(normalizedEnvelope));
  if (kv === DEFAULT_KV_ADAPTER) {
    try {
      getMobileDraftSafetyController().markDirty({
        entityType: "document",
        entityId: cleanDocId,
        ownerKey: cleanOwnerKey,
        payload: normalizedEnvelope,
        immediate: true,
      });
    } catch (error) {
      ignoreExpectedError(error, "storage_unavailable");
    }
  }
}

/**
 * Inspects an owner-scoped persisted crash draft snapshot without deleting corrupt payloads.
 * Only validly parsed entries belonging to `options.ownerKey` and older than `maxAgeMs` are evicted.
 */
function normalizeTrimmedString(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim();
}

export function inspectCrashDraft(
  docId: string,
  options: ReadCrashDraftOptions = {},
): CrashDraftInspection {
  const cleanDocId = docId.trim();
  const cleanOwnerKey = normalizeTrimmedString(options.ownerKey);
  if (!cleanDocId || !cleanOwnerKey) return { status: "missing" };
  const kv = options.kv ?? DEFAULT_KV_ADAPTER;
  const key = buildCrashDraftKey(cleanDocId, cleanOwnerKey);
  const raw = kv.read(key);
  const parsed = parseMobileCrashDraftEnvelope(raw, cleanDocId);
  if (parsed === null || raw === null) return { status: "missing" };

  if (!parsed.ok) {
    const diagnostic: CorruptCrashDraftDiagnostic = {
      key,
      docId: cleanDocId,
      reason: parsed.reason,
      detail: parsed.detail,
      raw,
    };
    console.warn("[mobile-crash-draft] corrupt crash draft retained", {
      key,
      docId: cleanDocId,
      reason: diagnostic.reason,
      detail: diagnostic.detail,
    });
    options.onCorrupt?.(diagnostic);
    return { status: "corrupt", ...diagnostic };
  }

  const envelopeOwnerKey = normalizeTrimmedString(parsed.value.ownerKey);
  if (!envelopeOwnerKey || envelopeOwnerKey !== cleanOwnerKey) {
    const diagnostic: CorruptCrashDraftDiagnostic = {
      key,
      docId: cleanDocId,
      reason: "invalid_field",
      detail: "mobile crash draft ownerKey missing or mismatched",
      raw,
    };
    console.warn("[mobile-crash-draft] mismatched owner crash draft retained", {
      key,
      docId: cleanDocId,
      reason: diagnostic.reason,
      detail: diagnostic.detail,
    });
    options.onCorrupt?.(diagnostic);
    return { status: "corrupt", ...diagnostic };
  }

  const draft: MobileCrashDraft = {
    docId: parsed.value.docId,
    baseVersion: parsed.value.baseVersion,
    markdown: parsed.value.markdown,
    updatedAt: parsed.value.updatedAt,
    ownerKey: envelopeOwnerKey,
  };
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_CRASH_DRAFT_MAX_AGE_MS;
  const now = options.now ?? Date.now();
  if (now - draft.updatedAt > maxAgeMs) {
    kv.remove(key);
    return { status: "expired", draft };
  }

  return { status: "ok", draft };
}

/**
 * Reads an owner-scoped persisted crash draft snapshot, retaining corrupt entries intact for
 * recovery/export while evicting validly parsed entries that exceed `maxAgeMs`.
 */
export function readCrashDraft(
  docId: string,
  options: ReadCrashDraftOptions = {},
): MobileCrashDraft | null {
  const inspection = inspectCrashDraft(docId, options);
  if (inspection.status !== "ok") return null;
  return inspection.draft;
}

/**
 * Clears the persisted SQLite crash draft for an explicit `ownerKey` after a confirmed save ack
 * or explicit discard. Refuses to delete anything when `ownerKey` is missing or blank.
 */
export interface SaveSettlementDraftClearInput {
  readonly ownerKey: string | undefined;
  readonly savedDocumentId: string;
  readonly activeDocumentId: string | null | undefined;
  readonly savedMarkdown: string;
  readonly latestDraftMarkdown: string | null;
  readonly result: {
    readonly mutationId: string | null;
    readonly document: DocumentRecord | null;
  };
  readonly settlementStatus?: LocalFirstMutationSettlementStatus | undefined;
}

/**
 * Pure I6 settlement guard deciding whether a save callback may delete the persisted crash draft.
 * Refuses to clear on missing `ownerKey`, document switch, concurrent edit, or unconfirmed offline
 * outbox enqueue (`saved_locally` / `in_flight` / etc.).
 */
export function shouldClearCrashDraftAfterSaveSettlement(
  input: SaveSettlementDraftClearInput,
): boolean {
  if (!input.ownerKey || !input.ownerKey.trim()) return false;
  if (input.activeDocumentId && input.activeDocumentId !== input.savedDocumentId) return false;
  if (input.latestDraftMarkdown !== input.savedMarkdown) return false;
  if (input.result.mutationId !== null) {
    return input.settlementStatus === SYNC_MUTATION_STATUSES.byKey.Applied;
  }
  return input.result.document !== null;
}

export function clearCrashDraft(
  docId: string,
  ownerKey: string | undefined,
  kv: CrashDraftKvAdapter = DEFAULT_KV_ADAPTER,
): void {
  const cleanDocId = docId.trim();
  const cleanOwnerKey = normalizeTrimmedString(ownerKey);
  if (!cleanDocId || !cleanOwnerKey) return;
  kv.remove(buildCrashDraftKey(cleanDocId, cleanOwnerKey));
  if (kv === DEFAULT_KV_ADAPTER) {
    void getMobileDraftSafetyController()
      .markClean("document", cleanDocId, cleanOwnerKey, { deletePersisted: true })
      .catch((error) => {
        console.warn(`[mobile-crash-draft] failed marking draft clean for ${cleanDocId}`, error);
      });
  }
}

/**
 * Finds a recoverable owner-scoped crash draft for an opened document. Automatically clears drafts
 * that match the canonical document content or have aged past `maxAgeMs`.
 */
export function findRecoverableCrashDraft(
  doc: Pick<DocumentRecord, "id" | "version" | "contentMarkdown">,
  options: ReadCrashDraftOptions = {},
): MobileCrashDraft | null {
  const draft = readCrashDraft(doc.id, options);
  if (!draft) return null;
  if (sha256Hex(draft.markdown) === sha256Hex(doc.contentMarkdown)) {
    clearCrashDraft(doc.id, options.ownerKey, options.kv);
    return null;
  }
  return draft;
}

export interface MobileEditorRebaseHandlerDeps {
  readonly documentId: DocumentId | undefined;
  readonly getOwnerKey?: (() => string | undefined) | undefined;
  readonly getActiveMarkdown: () => string;
  readonly getDocument: () => DocumentRecord | undefined;
  readonly getOutlineNodes?: (() => readonly OutlineNode[] | undefined) | undefined;
  readonly getComments?: (() => readonly EntityCommentRecord[] | undefined) | undefined;
  readonly getBindings?: (() => readonly AdeThreadBinding[] | undefined) | undefined;
  readonly sendCanvasMessage: (message: MobileHostToCanvasMessage) => void;
  readonly updateDocumentCache: (
    documentId: DocumentId,
    mergedMarkdown: string,
    mergedVersion: number,
  ) => DocumentRecord | undefined;
  readonly onApplied?: ((event: ActiveEditorRebaseEvent) => void) | undefined;
  readonly kv?: CrashDraftKvAdapter | undefined;
}

/**
 * Builds the `useRegisterActiveEditorRebase` handler bridging `SyncEngine` auto-merges into the
 * mounted mobile `EditorCanvasWebView` and TanStack `QueryClient` cache without clobbering
 * diverged active keystrokes.
 */
export function createMobileEditorRebaseHandler(
  deps: MobileEditorRebaseHandlerDeps,
): ActiveEditorRebaseHandler {
  return (event: ActiveEditorRebaseEvent) => {
    if (!deps.documentId || event.documentId !== deps.documentId) {
      return { applied: false };
    }

    const currentMarkdown = deps.getActiveMarkdown();
    const currentSha256 = sha256Hex(currentMarkdown);
    if (currentSha256 !== event.expectedBaseSha256) {
      return { applied: false, currentSha256 };
    }

    const updatedDoc = deps.updateDocumentCache(
      deps.documentId,
      event.mergedContentMarkdown,
      event.mergedVersion,
    );
    const currentDoc = updatedDoc ?? deps.getDocument();

    if (currentDoc) {
      const nextDoc: DocumentRecord = {
        ...currentDoc,
        contentMarkdown: event.mergedContentMarkdown,
        version: event.mergedVersion,
      };
      deps.sendCanvasMessage(
        toMobileCanvasDocumentUpdateMessage({
          document: nextDoc,
          bindings: deps.getBindings?.(),
          comments: deps.getComments?.(),
          outlineNodes: deps.getOutlineNodes?.(),
        }),
      );
    } else {
      deps.sendCanvasMessage({
        kind: "document_update",
        documentId: event.documentId,
        title: "",
        markdown: event.mergedContentMarkdown,
        version: Math.max(1, event.mergedVersion),
      });
    }

    const ownerKey = deps.getOwnerKey?.() ?? resolveMobileCrashDraftOwnerKey();
    if (ownerKey) {
      clearCrashDraft(deps.documentId, ownerKey, deps.kv);
    }
    deps.onApplied?.(event);

    return {
      applied: true,
      currentSha256: sha256Hex(event.mergedContentMarkdown),
    };
  };
}
