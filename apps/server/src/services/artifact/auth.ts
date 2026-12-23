import {
  InkadeError,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentRecord,
  type ScopeAction,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { loadAuthorizedActiveDocument, rethrowAsResourceNotFound } from "../scope-guard.ts";
import type { ArtifactServiceKernel } from "./types.ts";

type ArtifactScopeAction = Exclude<Exclude<ScopeAction, "hard_delete">, "admin">;

function artifactNotFound(artifactId: DocumentArtifactId): InkadeError {
  return new InkadeError("NOT_FOUND", `Artifact "${artifactId}" not found`);
}

export async function loadAuthorizedArtifactDocument(
  kernel: ArtifactServiceKernel,
  principal: Principal,
  documentId: DocumentId,
  action: ArtifactScopeAction,
): Promise<DocumentRecord> {
  const { doc } = await loadAuthorizedActiveDocument(kernel, principal, documentId, action);
  return doc;
}

export async function loadAuthorizedArtifactRecord(
  kernel: ArtifactServiceKernel,
  principal: Principal,
  artifactId: DocumentArtifactId,
  action: ArtifactScopeAction,
): Promise<{ readonly artifact: DocumentArtifact; readonly doc: DocumentRecord }> {
  const artifact = await kernel.blob.getDocumentArtifactById(
    principal.workspaceId,
    artifactId,
  );
  if (!artifact) {
    throw artifactNotFound(artifactId);
  }
  // The parent document is loaded behind the child-resource contract: an unreadable or trashed
  // parent must be indistinguishable from an absent artifact, and the error must never name the
  // hidden `doc_*` id.
  let doc: DocumentRecord;
  try {
    doc = await loadAuthorizedArtifactDocument(kernel, principal, artifact.documentId, action);
  } catch (err) {
    rethrowAsResourceNotFound(err, `Artifact "${artifactId}" not found`);
  }
  return { artifact, doc };
}
