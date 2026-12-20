import { defineLiteralSet } from "../domain-literals.ts";

/**
 * Zod-free audit principal kind literal set shared between full `@inkade/core`
 * schemas and lightweight `@inkade/core/clipper-lite` hosts.
 */
export const AUDIT_PRINCIPAL_KINDS = /*#__PURE__*/ defineLiteralSet(["user", "token"]);
export type AuditPrincipalKind = (typeof AUDIT_PRINCIPAL_KINDS.values)[number];
