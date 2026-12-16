import {
  documentIdSchema,
  isPlainRecord,
  outlineNodeIdSchema,
  type DocumentId,
  type OutlineNodeId,
} from "@inkade/core";
import {
  readLocalStorageJson,
  removeLocalStorageKey,
  writeLocalStorageJson,
} from "./storage.ts";

/**
 * Device-local "continue last outline" pointer. This is deliberately NOT a synced preference and
 * NOT an unsynced draft: it stores only ids (never a title or body) and is wiped with every
 * user-scoped cache on sign-out, identity switch, and forced revocation.
 */
export const CONTINUE_LAST_OUTLINE_STORAGE_PREFIX = "inkade:continue-last:v1:";

export interface ContinueLastOutlineIdentity {
  readonly origin: string;
  readonly userId: string;
  readonly workspaceId: string;
}

export interface ContinueLastOutlineRecord {
  readonly docId: DocumentId;
  readonly nodeId: OutlineNodeId;
  readonly updatedAt: string;
  readonly dismissedDate?: string | undefined;
}

export function resolveContinueLastOutlineIdentity(input: {
  readonly origin?: string | null | undefined;
  readonly userId?: string | null | undefined;
  readonly workspaceId?: string | null | undefined;
}): ContinueLastOutlineIdentity | null {
  const origin = input.origin?.trim();
  const userId = input.userId?.trim();
  const workspaceId = input.workspaceId?.trim();
  if (!origin || !userId || !workspaceId) return null;
  return { origin, userId, workspaceId };
}

function continueLastOutlineStorageKey(identity: ContinueLastOutlineIdentity): string {
  return `${CONTINUE_LAST_OUTLINE_STORAGE_PREFIX}${encodeURIComponent(identity.origin)}:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.workspaceId)}`;
}

function parseContinueLastRecord(raw: unknown): ContinueLastOutlineRecord | null {
  if (!isPlainRecord(raw)) return null;
  const docId = documentIdSchema.safeParse(raw.docId);
  const nodeId = outlineNodeIdSchema.safeParse(raw.nodeId);
  if (!docId.success || !nodeId.success) return null;
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt.trim() : "";
  if (!updatedAt) return null;
  const dismissedDate =
    typeof raw.dismissedDate === "string" && raw.dismissedDate.trim().length > 0
      ? raw.dismissedDate.trim()
      : undefined;
  return {
    docId: docId.data,
    nodeId: nodeId.data,
    updatedAt,
    ...(dismissedDate ? { dismissedDate } : {}),
  };
}

export function readContinueLastOutline(
  identity: ContinueLastOutlineIdentity,
): ContinueLastOutlineRecord | null {
  const raw = readLocalStorageJson<unknown>(continueLastOutlineStorageKey(identity));
  return parseContinueLastRecord(raw);
}

export function writeContinueLastOutline(
  identity: ContinueLastOutlineIdentity,
  edit: {
    readonly docId: DocumentId;
    readonly nodeId: OutlineNodeId;
    readonly updatedAt?: string | undefined;
  },
): boolean {
  const existing = readContinueLastOutline(identity);
  const updatedAt = edit.updatedAt?.trim() || new Date().toISOString();
  return writeLocalStorageJson(continueLastOutlineStorageKey(identity), {
    docId: edit.docId,
    nodeId: edit.nodeId,
    updatedAt,
    ...(existing?.dismissedDate ? { dismissedDate: existing.dismissedDate } : {}),
  });
}

export function dismissContinueLastOutlineForDate(
  identity: ContinueLastOutlineIdentity,
  date: string,
): boolean {
  const existing = readContinueLastOutline(identity);
  const trimmedDate = date.trim();
  if (!existing || !trimmedDate) return false;
  return writeLocalStorageJson(continueLastOutlineStorageKey(identity), {
    docId: existing.docId,
    nodeId: existing.nodeId,
    updatedAt: existing.updatedAt,
    dismissedDate: trimmedDate,
  });
}

export function clearContinueLastOutline(identity: ContinueLastOutlineIdentity): void {
  removeLocalStorageKey(continueLastOutlineStorageKey(identity));
}
