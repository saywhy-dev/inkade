import type { DocumentId, Space } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { loadAuthorizedDocument, type AuthorizedDocument } from "../scope-guard.ts";

/**
 * Brand-gated write-authorized document load shared by single-log and batch rollback.
 * `allowTrashed` stays on: each caller decides whether a trashed document is legal for it.
 */
export async function loadWriteAuthorizedDocument(
  kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">,
  principal: Principal,
  documentId: DocumentId,
  allSpaces: readonly Space[],
): Promise<AuthorizedDocument<"write">> {
  const loaded = await loadAuthorizedDocument(
    kernel,
    principal,
    documentId,
    "write",
    { allowTrashed: true, allSpaces },
  );
  return loaded.doc;
}
