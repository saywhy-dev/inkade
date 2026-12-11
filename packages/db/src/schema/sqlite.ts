// Canonical SQLite schema split by domain. Re-exports every table so
// existing `@inkade/db` / `./schema/sqlite` consumers resolve the complete V2 schema.
export * from "./sqlite/workspace-auth.ts";
export * from "./sqlite/documents.ts";
export * from "./sqlite/entities-kernel.ts";
export * from "./sqlite/agent-collab.ts";
export * from "./sqlite/document-intel.ts";
export * from "./sqlite/sync-ops.ts";
export * from "./sqlite/extensions.ts";
export * from "./sqlite/work-items.ts";
