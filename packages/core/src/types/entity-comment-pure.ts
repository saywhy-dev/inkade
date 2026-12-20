import { defineLiteralSet } from "../domain-literals.ts";

/**
 * Zod-free comment anchor kind literal set shared between full `@inkade/core`
 * schemas and lightweight `@inkade/core/clipper-lite` hosts.
 */
export const COMMENT_ANCHOR_KINDS = /*#__PURE__*/ defineLiteralSet([
  "entity",
  "text_quote",
  "pdf_region",
]);
export type CommentAnchorKind = (typeof COMMENT_ANCHOR_KINDS.values)[number];
