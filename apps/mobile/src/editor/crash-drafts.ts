import {
  sha256Hex,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentRecord,
  type MobileHostToCanvasMessage,
  type OutlineNode,
} from "@inkade/core";
import type { ActiveEditorRebaseHandler } from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { getMobileDraftSafetyController } from "../storage/draft-safety-store.ts";
import { readKvString, removeKvKey, writeKvStringStrict } from "../storage/kv.ts";
import { toMobileCanvasDocumentUpdateMessage } from "./editor-canvas-mappers.ts";

export const CRASH_DRAFT_KEY_PREFIX = "inkade.mobile.crashDraft:" as const;
const DEFAULT_CRASH_DRAFT_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 7;

export interface MobileCrashDraft {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
  readonly updatedAt: number;
}

export interface CrashDraftKvAdapter {
  readonly read: (key: string) => string | null;
  readonly write: (key: string, value: string) => void;
  readonly remove: (key: string) => void;
}

export interface ReadCrashDraftOptions {
  readonly maxAgeMs?: number | undefined;
  readonly now?: number | undefined;
  readonly kv?: CrashDraftKvAdapter | undefined;
}

const DEFAULT_KV_ADAPTER: CrashDraftKvAdapter = {
  read: readKvString,
  write: writeKvStringStrict,
  remove: removeKvKey,
};

export function buildCrashDraftKey(docId: string): string {
  return `${CRASH_DRAFT_KEY_PREFIX}${docId.trim()}`;
}

function isValidCrashDraftRecord(value: unknown, expectedDocId: string): value is MobileCrashDraft {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.docId === "string" &&
    candidate.docId === expectedDocId &&
    typeof candidate.baseVersion === "number" &&
    Number.isFinite(candidate.baseVersion) &&
    candidate.baseVersion >= 0 &&
    typeof candidate.markdown === "string" &&
    typeof candidate.updatedAt === "number" &&
    Number.isFinite(candidate.updatedAt) &&
    candidate.updatedAt > 0
  );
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
 * Persists a dirty document draft snapshot into SQLite KV so abrupt app kills or crashes
 * never drop unsaved mobile edits.
 */
export function saveCrashDraft(
  draft: MobileCrashDraft,
  kv: CrashDraftKvAdapter = DEFAULT_KV_ADAPTER,
): void {
  const cleanDocId = draft.docId.trim();
  if (!cleanDocId || !Number.isFinite(draft.baseVersion) || !Number.isFinite(draft.updatedAt)) {
    return;
  }
  const normalized: MobileCrashDraft = {
    docId: cleanDocId,
    baseVersion: Math.max(0, Math.floor(draft.baseVersion)),
    markdown: draft.markdown,
    updatedAt: Math.max(1, Math.floor(draft.updatedAt)),
  };
  kv.write(buildCrashDraftKey(cleanDocId), JSON.stringify(normalized));
}

/**
 * Reads a persisted crash draft snapshot, auto-evicting corrupt or expired entries.
 */
export function readCrashDraft(
  docId: string,
  options: ReadCrashDraftOptions = {},
): MobileCrashDraft | null {
  const cleanDocId = docId.trim();
  if (!cleanDocId) return null;
  const kv = options.kv ?? DEFAULT_KV_ADAPTER;
  const key = buildCrashDraftKey(cleanDocId);
  const raw = kv.read(key);
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    kv.remove(key);
    return null;
  }

  if (!isValidCrashDraftRecord(parsed, cleanDocId)) {
    kv.remove(key);
    return null;
  }

  const maxAgeMs = options.maxAgeMs ?? DEFAULT_CRASH_DRAFT_MAX_AGE_MS;
  const now = options.now ?? Date.now();
  if (now - parsed.updatedAt > maxAgeMs) {
    kv.remove(key);
    return null;
  }

  return parsed;
}

/**
 * Clears the persisted SQLite crash draft after a confirmed save ack or explicit discard.
 */
export function clearCrashDraft(
  docId: string,
  kv: CrashDraftKvAdapter = DEFAULT_KV_ADAPTER,
): void {
  const cleanDocId = docId.trim();
  if (!cleanDocId) return;
  kv.remove(buildCrashDraftKey(cleanDocId));
  if (kv === DEFAULT_KV_ADAPTER) {
    void getMobileDraftSafetyController()
      .markClean("document", cleanDocId, undefined, { deletePersisted: false })
      .catch((error) => {
        console.warn(`[mobile-crash-draft] failed marking draft clean for ${cleanDocId}`, error);
      });
  }
}

/**
 * Finds a recoverable crash draft for an opened document. Automatically clears drafts that
 * match the canonical document content or have aged past `maxAgeMs`.
 */
export function findRecoverableCrashDraft(
  doc: Pick<DocumentRecord, "id" | "version" | "contentMarkdown">,
  options: ReadCrashDraftOptions = {},
): MobileCrashDraft | null {
  const draft = readCrashDraft(doc.id, options);
  if (!draft) return null;
  if (sha256Hex(draft.markdown) === sha256Hex(doc.contentMarkdown)) {
    clearCrashDraft(doc.id, options.kv);
    return null;
  }
  return draft;
}

export interface MobileEditorRebaseHandlerDeps {
  readonly documentId: DocumentId | undefined;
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
        version: Math.max(currentDoc.version, event.mergedVersion),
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

    clearCrashDraft(deps.documentId, deps.kv);
    deps.onApplied?.(event);

    return {
      applied: true,
      currentSha256: sha256Hex(event.mergedContentMarkdown),
    };
  };
}
