import { DOCUMENT_KINDS, SYNC_OP_NAMES, type DocumentKind, type SyncOpName } from "@inkade/core";

/**
 * Single outline-conflict verdict shared by the drawer (which hides the duplicate affordance) and
 * the duplicate handler (which fail-closes). Outline documents are mutated through outline node
 * operations, so any of the three signals — the conflicting op, the server conflict payload, or the
 * document kind — must block the duplicate path.
 */
export function isOutlineConflict(
  opKind: SyncOpName | null | undefined,
  hasOutlineDetail: boolean,
  documentKind: DocumentKind | null | undefined,
): boolean {
  return (
    opKind === SYNC_OP_NAMES.byKey.OutlineBatch ||
    hasOutlineDetail ||
    documentKind === DOCUMENT_KINDS.byKey.Outline
  );
}
