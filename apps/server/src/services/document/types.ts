import type {
  DocumentId,
  DocumentRecord,
  OutlineNode,
  RevisionId,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  EntityAttachmentRepo,
  EntityLinkRepo,
  EntityPropertyRepo,
  OutlineRepo,
  OutlineRevisionRestoreResult,
  RagIndexRepo,
  RevisionRepo,
  SearchFtsRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import type { OramaIndexService } from "../orama-index-service.ts";
import type { LoadAuthorizedDocumentDeps } from "../scope-guard.ts";
import type { WakeService } from "../wake-service.ts";

export interface DocumentServiceRepos {
  readonly tx: TransactionRunner;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionRepo: RevisionRepo;
  readonly entityLinkRepo: EntityLinkRepo;
  readonly spaceRepo: SpaceRepo;
  readonly entityPropertyRepo: EntityPropertyRepo;
  readonly attachmentRepo?: AttachmentRepo | undefined;
  readonly entityAttachmentRepo?: EntityAttachmentRepo | undefined;
  readonly ragIndexRepo?: RagIndexRepo | undefined;
  readonly searchFtsRepo?: SearchFtsRepo | undefined;
}

export interface AttestOwnerDocumentInput {
  readonly expectedContentHash?: string | undefined;
}

export interface PurgedDocumentResources {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
  readonly storageKeys: readonly string[];
}

export type RestoreOutlineRevisionSnapshotFn = (
  principal: Principal,
  documentId: DocumentId,
  targetRevisionId: RevisionId,
  changeSummary?: string,
  options?: { readonly suppressSse?: boolean | undefined },
) => Promise<OutlineRevisionRestoreResult>;

export interface PromoteOutlineSubtreeInput {
  readonly documentId?: DocumentId | undefined;
  readonly targetSpaceId: SpaceId;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly keepLinkInNode?: boolean | undefined;
}

export interface PromoteOutlineSubtreeResult {
  readonly article: DocumentRecord;
  readonly updatedNode: OutlineNode | null;
}

export interface DocumentCleanupDeps {
  readonly oramaIndex?: OramaIndexService | undefined;
  readonly deleteAttachmentBlobs?: ((keys: readonly string[]) => Promise<void>) | undefined;
}

export interface DocumentServiceDeps {
  readonly repos: DocumentServiceRepos;
  readonly sseHub: SseHub;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
  readonly auditService?: AuditService | undefined;
  readonly restoreOutlineRevisionSnapshot?: RestoreOutlineRevisionSnapshotFn | undefined;
  readonly wakeService?: WakeService | undefined;
  readonly cleanupDeps?: DocumentCleanupDeps | undefined;
}

export function docAuthDeps(deps: Pick<DocumentServiceDeps, "repos">): LoadAuthorizedDocumentDeps {
  return {
    documentRepo: deps.repos.documentRepo,
    spaceRepo: deps.repos.spaceRepo,
  };
}
