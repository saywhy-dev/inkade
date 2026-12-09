import {
  InkadeError,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { loadAuthorizedActiveDocument, rethrowAsResourceNotFound } from "../scope-guard.ts";
import type { ArtifactServiceRepos } from "./types.ts";

function artifactNotFound(artifactId: DocumentArtifactId): InkadeError {
  return new InkadeError("NOT_FOUND", `Artifact "${artifactId}" not found`);
}

export async function loadAuthorizedArtifactDocument(
  repos: ArtifactServiceRepos,
  principal: Principal,
  documentId: DocumentId,
  action: "read" | "append" | "write" | "soft_delete",
): Promise<DocumentRecord> {
  const { doc } = await loadAuthorizedActiveDocument(
    { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
    principal,
    documentId,
    action,
  );
  return doc;
}

export async function loadAuthorizedArtifactRecord(
  repos: ArtifactServiceRepos,
  principal: Principal,
  artifactId: DocumentArtifactId,
  action: "read" | "append" | "write" | "soft_delete",
): Promise<{ readonly artifact: DocumentArtifact; readonly doc: DocumentRecord }> {
  const artifact = await repos.attachmentRepo.getDocumentArtifactById(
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
    doc = await loadAuthorizedArtifactDocument(repos, principal, artifact.documentId, action);
  } catch (err) {
    rethrowAsResourceNotFound(err, `Artifact "${artifactId}" not found`);
  }
  return { artifact, doc };
}
