import { defineLiteralSet } from "../domain-literals.ts";
/**
 * Zod-free export/manifest constants shared by the browser SDK bundle (keeps the SDK root
 * entrypoint free of the zod runtime) and re-exported from the schema-bearing export contract.
 */
export const INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH = "_inkade/attachments.json";

export const INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION = 1 as const;

/** HTTP receipt headers a browser client is allowed to read for an export response. */
export const INKADE_EXPORT_RECEIPT_HEADERS = /*#__PURE__*/ defineLiteralSet([
  "X-Inkade-Export-Completeness",
  "X-Inkade-Export-Attachments-Count",
  "X-Inkade-Export-Missing-Attachments-Count",
  "X-Inkade-Export-Documents-Count",
]);

export const INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH = "_inkade/objects.json";
export const INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION = 1 as const;
export const INKADE_STANDALONE_BLOB_PATH_PREFIX = "objects/blobs/";

export const INKADE_WORKSPACE_BACKUP_MANIFEST_PATH = "_inkade/backup-manifest.json";
export const INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION = 1 as const;
