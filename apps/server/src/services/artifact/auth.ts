import {
  InkadeError,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentRecord,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { loadAuthorizedActiveDocument } from "../scope-guard.ts";
import type { ArtifactServiceRepos } from "./types.ts";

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
    throw new InkadeError("NOT_FOUND", `Artifact "${artifactId}" not found`);
  }
  const doc = await loadAuthorizedArtifactDocument(repos, principal, artifact.documentId, action);
  return { artifact, doc };
}
