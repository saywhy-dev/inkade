/**
 * Single outline-conflict verdict shared by the drawer (which hides the duplicate affordance) and
 * the duplicate handler (which fail-closes). Outline documents are mutated through outline node
 * operations, so any of the three signals — the conflicting op, the server conflict payload, or the
 * document kind — must block the duplicate path.
 */
export function isOutlineConflict(
  opKind: string | null | undefined,
  hasOutlineDetail: boolean,
  documentKind: string | null | undefined,
): boolean {
  return opKind === "outline.batch" || hasOutlineDetail || documentKind === "outline";
}
