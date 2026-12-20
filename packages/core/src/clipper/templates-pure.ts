import { defineLiteralSet } from "../domain-literals.ts";

/**
 * Zod-free Clipper template property type literal set shared between full `@inkade/core`
 * schemas and lightweight `@inkade/core/clipper-lite` hosts.
 */
export const CLIPPER_PROPERTY_TYPES = /*#__PURE__*/ defineLiteralSet([
  "text",
  "number",
  "boolean",
  "list",
  "date",
]);
export type ClipperPropertyType = (typeof CLIPPER_PROPERTY_TYPES.values)[number];
