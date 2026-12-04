import type { DocumentId, Space } from "@inkade/core";
import type { Principal } from "../../types.ts";
import { loadAuthorizedDocument, type AuthorizedDocument } from "../scope-guard.ts";
import type { AuditRollbackServiceDeps } from "./contracts.ts";

/**
 * Brand-gated write-authorized document load shared by single-log and batch rollback.
 * `allowTrashed` stays on: each caller decides whether a trashed document is legal for it.
 */
export async function loadWriteAuthorizedDocument(
  deps: Pick<AuditRollbackServiceDeps, "documentRepo" | "spaceRepo">,
  principal: Principal,
  documentId: DocumentId,
  allSpaces: readonly Space[],
): Promise<AuthorizedDocument<"write">> {
  const loaded = await loadAuthorizedDocument(
    { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
    principal,
    documentId,
    "write",
    { allowTrashed: true, allSpaces },
  );
  return loaded.doc;
}
