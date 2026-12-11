import {
  InkadeError,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  asWorkspaceId,
  computeScopeHash,
  isInkadeError,
  type DocumentId,
  type HighlightId,
  type InkadeErrorCode,
  type OutlineNodeId,
  type SavedViewId,
  type SpaceId,
  type SyncEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushErrorCode,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  type TemplateId,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  OutlineRepo,
  PreferencesRepo,
  PropertySchemaRepo,
  RevisionLinkRepo,
  SpaceRepo,
  SyncClientIdAliasRecord,
  SyncRepo,
  TagRepo,
  TransactionRunner,
  WorkspaceRepo,
} from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { DocumentService } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import {
  type SyncOpHandledResult,
  SyncRejectedError,
  handleDocumentSyncOp,
} from "./sync-push-document.ts";
import { handleEntitySyncOp } from "./sync-push-entities.ts";
import { handleOutlineSyncOp } from "./sync-push-outline.ts";
import type { SyncBlobReader } from "./types.ts";

export interface SyncPushServiceDeps {
  readonly tx: TransactionRunner;
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly propertySchemaRepo: PropertySchemaRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly preferencesRepo: PreferencesRepo;
  readonly attachmentRepo: AttachmentRepo;
  readonly tagRepo: TagRepo;
  readonly sseHub: SseHub;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly blobReader?: SyncBlobReader | undefined;
}

class ClientAliasLookup {
  private readonly byType = new Map<string, Map<string, string>>();

  constructor(records: readonly SyncClientIdAliasRecord[]) {
    for (const rec of records) {
      let typeMap = this.byType.get(rec.entityType);
      if (!typeMap) {
        typeMap = new Map<string, string>();
        this.byType.set(rec.entityType, typeMap);
      }
      typeMap.set(rec.clientEntityId, rec.canonicalEntityId);
    }
  }

  resolve(entityType: string, id: string): string {
    return this.byType.get(entityType)?.get(id) ?? id;
  }

  doc(id: DocumentId): DocumentId {
    return asDocumentId(this.resolve("document", id));
  }

  space(id: SpaceId): SpaceId {
    return asSpaceId(this.resolve("space", id));
  }

  outlineNode(id: string): OutlineNodeId {
    return asOutlineNodeId(this.resolve("outline_node", id));
  }

  highlight(id: HighlightId): HighlightId {
    return asHighlightId(this.resolve("highlight", id));
  }

  template(id: TemplateId): TemplateId {
    return asTemplateId(this.resolve("document_template", id));
  }

  savedView(id: SavedViewId): SavedViewId {
    return asSavedViewId(this.resolve("saved_view", id));
  }
}

function rewriteOpWithAliases(op: SyncMutationOp, aliases: ClientAliasLookup): SyncMutationOp {
  switch (op.kind) {
    case "document.create":
      return {
        ...op,
        input: {
          ...op.input,
          spaceId: aliases.space(op.input.spaceId),
        },
      };
    case "document.update_content":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
      };
    case "document.patch_meta":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined
            ? { spaceId: aliases.space(op.patch.spaceId) }
            : {}),
        },
      };
    case "outline.batch":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
        operations: op.operations.map((subOp) => {
          if (subOp.op === "create") {
            return {
              ...subOp,
              parentNodeId: subOp.parentNodeId ? aliases.outlineNode(subOp.parentNodeId) : null,
              ...(subOp.afterNodeId ? { afterNodeId: aliases.outlineNode(subOp.afterNodeId) } : {}),
              ...(subOp.beforeNodeId
                ? { beforeNodeId: aliases.outlineNode(subOp.beforeNodeId) }
                : {}),
              ...(subOp.mirrorOfNodeId
                ? { mirrorOfNodeId: aliases.outlineNode(subOp.mirrorOfNodeId) }
                : {}),
            };
          }
          if (subOp.op === "update") {
            return {
              ...subOp,
              nodeId: aliases.outlineNode(subOp.nodeId),
              ...(subOp.mirrorOfNodeId
                ? { mirrorOfNodeId: aliases.outlineNode(subOp.mirrorOfNodeId) }
                : {}),
              ...(subOp.rolledOverToDocId
                ? { rolledOverToDocId: aliases.doc(subOp.rolledOverToDocId) }
                : {}),
            };
          }
          if (subOp.op === "move") {
            return {
              ...subOp,
              nodeId: aliases.outlineNode(subOp.nodeId),
              parentNodeId: subOp.parentNodeId ? aliases.outlineNode(subOp.parentNodeId) : null,
              ...(subOp.afterNodeId ? { afterNodeId: aliases.outlineNode(subOp.afterNodeId) } : {}),
              ...(subOp.beforeNodeId
                ? { beforeNodeId: aliases.outlineNode(subOp.beforeNodeId) }
                : {}),
            };
          }
          return {
            ...subOp,
            nodeId: aliases.outlineNode(subOp.nodeId),
          };
        }),
      };
    case "daily.append":
      return {
        ...op,
        nodeId: aliases.outlineNode(op.nodeId),
      };
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
      return {
        ...op,
        entityId: aliases.highlight(op.entityId),
        documentId: aliases.doc(op.documentId),
      };
    case "highlight_comment.create":
    case "highlight_comment.delete":
      return {
        ...op,
        highlightId: aliases.highlight(op.highlightId),
        documentId: aliases.doc(op.documentId),
      };
    case "space.upsert":
      return {
        ...op,
        entityId: aliases.space(op.entityId),
        input: {
          ...op.input,
          ...(op.input.parentId !== undefined && op.input.parentId !== null
            ? { parentId: aliases.space(op.input.parentId) }
            : {}),
        },
      };
    case "space.archive":
    case "space.delete":
      return {
        ...op,
        entityId: aliases.space(op.entityId),
      };
    case "space_property_schema.upsert":
      return {
        ...op,
        ...(op.spaceId !== undefined ? { spaceId: aliases.space(op.spaceId) } : {}),
        ...(op.templateId !== undefined ? { templateId: aliases.template(op.templateId) } : {}),
      };
    case "document_template.upsert":
    case "document_template.delete":
      return {
        ...op,
        entityId: aliases.template(op.entityId),
      };
    case "saved_view.upsert":
    case "saved_view.delete":
      return {
        ...op,
        entityId: aliases.savedView(op.entityId),
      };
    case "preferences.patch":
      return op;
    case "pdf_annotation.upsert":
      return {
        ...op,
        documentId: aliases.doc(op.documentId),
        ...(op.noteNodeId !== undefined ? { noteNodeId: aliases.outlineNode(op.noteNodeId) } : {}),
      };
    case "pdf_annotation.delete":
      return {
        ...op,
        documentId: aliases.doc(op.documentId),
      };
    case "tag.upsert_meta":
      return op;
    case "attachment.bind_document":
      return {
        ...op,
        documentId: aliases.doc(op.documentId),
      };
  }
}

function mapInkadeErrorCode(code: InkadeErrorCode): SyncPushErrorCode {
  switch (code) {
    case "NOT_FOUND":
    case "FORBIDDEN":
    case "UNAUTHORIZED":
    case "SESSION_EXPIRED":
    case "TOKEN_REVOKED":
    case "VALIDATION_ERROR":
    case "CONFLICT":
    case "VERSION_CONFLICT":
    case "INVALID_PARENT_CYCLE":
    case "SECTION_NOT_FOUND":
    case "HARD_DELETE_BLOCKED":
    case "RATE_LIMITED":
    case "INTERNAL_ERROR":
      return code;
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

function isSqlitePrimaryKeyCollision(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const msg = err.message;
  const code = (err as { code?: unknown }).code;
  return (
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    (msg.includes("UNIQUE constraint failed:") && msg.includes(".id")) ||
    msg.includes("PRIMARY KEY constraint failed")
  );
}

function mapMutationErrorToRejectedResult(
  mutationId: string,
  err: unknown,
): SyncPushMutationResult {
  if (err instanceof SyncRejectedError) {
    return {
      mutationId,
      status: "rejected",
      errorCode: err.errorCode,
      errorMessage: err.message,
    };
  }
  if (isInkadeError(err)) {
    return {
      mutationId,
      status: "rejected",
      errorCode: mapInkadeErrorCode(err.code),
      errorMessage: err.message,
    };
  }
  if (isSqlitePrimaryKeyCollision(err)) {
    return {
      mutationId,
      status: "rejected",
      errorCode: "FORBIDDEN",
      errorMessage: "Entity ID belongs to another workspace or conflicts with existing ownership",
    };
  }
  if (err instanceof Error && err.name === "ZodError") {
    return {
      mutationId,
      status: "rejected",
      errorCode: "VALIDATION_ERROR",
      errorMessage: err.message,
    };
  }
  return {
    mutationId,
    status: "rejected",
    errorCode: "INTERNAL_ERROR",
    errorMessage: err instanceof Error ? err.message : "Unknown sync push error",
  };
}

const APPLIED_MUTATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const APPLIED_MUTATION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Mirrors `inferSyncEntityTypeFromOp` in `@inkade/sync-engine` (client-side): the entity a
 * mutation settles into on the client replica. Used to echo the *entity's own* `entity_seq`
 * back as `result.syncSeq` instead of the workspace-global `currentSeq`.
 */
const RESULT_ENTITY_TYPE_BY_OP_KIND = {
  "document.create": "document",
  "document.update_content": "document",
  "document.patch_meta": "document",
  "document.trash": "document",
  "document.restore": "document",
  "markdown_task.patch": "document",
  "outline.batch": "document",
  "daily.append": "document",
  "highlight.create": "document_highlight",
  "highlight.patch": "document_highlight",
  "highlight.delete": "document_highlight",
  "highlight_comment.create": "highlight_comment",
  "highlight_comment.delete": "highlight_comment",
  "space.upsert": "space",
  "space.archive": "space",
  "space.delete": "space",
  "space_property_schema.upsert": "space_property_schema",
  "document_template.upsert": "document_template",
  "document_template.delete": "document_template",
  "saved_view.upsert": "saved_view",
  "saved_view.delete": "saved_view",
  "preferences.patch": "user_preferences",
  "pdf_annotation.upsert": "document_asset",
  "pdf_annotation.delete": "document_asset",
  "tag.upsert_meta": "workspace_tag",
  "attachment.bind_document": "attachment_meta",
} as const satisfies Record<SyncMutationOp["kind"], SyncEntityType>;

function buildScopedIdempotencyClientKey(principal: Principal, clientId: string): string {
  const actorKey = resolvePrincipalActorKey(principal);
  const scopeHash = computeScopeHash(principal.scope);
  return `${clientId}::${actorKey}::${scopeHash}`;
}

export class SyncPushService {
  private readonly deps: SyncPushServiceDeps;
  private readonly lastPrunedAtByWorkspace = new Map<string, number>();

  constructor(deps: SyncPushServiceDeps) {
    this.deps = deps;
  }

  private async maybePruneExpiredAppliedMutations(workspaceId: string): Promise<void> {
    const now = Date.now();
    const lastPrunedAt = this.lastPrunedAtByWorkspace.get(workspaceId) ?? 0;
    if (now - lastPrunedAt < APPLIED_MUTATION_PRUNE_INTERVAL_MS) {
      return;
    }
    this.lastPrunedAtByWorkspace.set(workspaceId, now);
    const cutoffIso = new Date(now - APPLIED_MUTATION_RETENTION_MS).toISOString();
    await this.deps.syncRepo.pruneAppliedMutationsOlderThan(asWorkspaceId(workspaceId), cutoffIso);
  }

  async push(principal: Principal, req: SyncPushRequest): Promise<SyncPushResponse> {
    const protocolVersion = req.protocolVersion ?? SYNC_MIN_PROTOCOL_VERSION;
    if (
      protocolVersion < SYNC_MIN_PROTOCOL_VERSION ||
      protocolVersion > SYNC_MAX_PROTOCOL_VERSION
    ) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Unsupported sync protocolVersion ${protocolVersion}`,
      );
    }
    if (req.mutations.length > SYNC_MAX_PUSH_BATCH_SIZE) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Sync push batch exceeds max size ${SYNC_MAX_PUSH_BATCH_SIZE}`,
      );
    }

    const workspaceId = principal.workspaceId;
    await this.maybePruneExpiredAppliedMutations(workspaceId);
    const results: SyncPushMutationResult[] = [];
    let batchMutated = false;

    for (const envelope of req.mutations) {
      const outcome = await this.processSingleMutation(principal, req.clientId, envelope);
      if (outcome.mutated) {
        batchMutated = true;
      }
      results.push(outcome.result);
    }

    const finalState = await this.deps.syncRepo.ensureWorkspaceState(workspaceId);
    if (batchMutated) {
      this.deps.sseHub.publish({
        type: "sync.poke",
        workspaceId,
        spaceId: null,
        actorType: principal.actorType,
        payload: {
          syncSeq: finalState.currentSeq,
          syncEpoch: finalState.syncEpoch,
          reason: "sync_push",
        },
      });
    }

    return {
      protocolVersion: 1,
      serverCurrentSeq: finalState.currentSeq,
      syncEpoch: finalState.syncEpoch,
      results,
    };
  }

  private async processSingleMutation(
    principal: Principal,
    clientId: string,
    envelope: SyncMutationEnvelope,
  ): Promise<{ result: SyncPushMutationResult; mutated: boolean }> {
    const workspaceId = principal.workspaceId;
    const idempotencyClientKey = buildScopedIdempotencyClientKey(principal, clientId);

    return this.deps.tx.runInTx(async () => {
      const cached = await this.deps.syncRepo.getAppliedMutation(
        workspaceId,
        idempotencyClientKey,
        envelope.mutationId,
      );
      if (cached && cached.status !== "conflict" && cached.status !== "rejected") {
        const parsed = JSON.parse(cached.resultJson) as SyncPushMutationResult;
        return {
          result: {
            ...parsed,
            idempotentReplay: true,
          },
          mutated: false,
        };
      }

      const aliasRecords = await this.deps.syncRepo.listClientAliases(
        workspaceId,
        idempotencyClientKey,
      );
      const aliasLookup = new ClientAliasLookup(aliasRecords);
      const rewrittenOp = rewriteOpWithAliases(envelope.op, aliasLookup);

      let handled: SyncOpHandledResult;
      try {
        handled = await this.deps.tx.runInTx(async () =>
          this.dispatchOperation(principal, idempotencyClientKey, rewrittenOp),
        );
      } catch (err) {
        // intentional-fallback: map mutation error to a rejected structured result
        return {
          result: mapMutationErrorToRejectedResult(envelope.mutationId, err),
          mutated: false,
        };
      }

      const postMutationState = await this.deps.syncRepo.ensureWorkspaceState(workspaceId);
      const resultSyncSeq = await this.resolveResultSyncSeq(
        workspaceId,
        rewrittenOp,
        handled,
        postMutationState.currentSeq,
      );
      const result: SyncPushMutationResult = {
        mutationId: envelope.mutationId,
        status: handled.status,
        ...(handled.canonicalEntityId !== undefined
          ? { canonicalEntityId: handled.canonicalEntityId }
          : {}),
        ...(handled.canonicalDocumentId !== undefined
          ? { canonicalDocumentId: handled.canonicalDocumentId }
          : {}),
        ...(handled.newVersion !== undefined ? { newVersion: handled.newVersion } : {}),
        ...(handled.status === "applied" || handled.status === "merged"
          ? { syncSeq: resultSyncSeq }
          : {}),
        ...(handled.conflict !== undefined ? { conflict: handled.conflict } : {}),
        ...(handled.mergeReview !== undefined ? { mergeReview: handled.mergeReview } : {}),
        ...(handled.entity !== undefined ? { entity: handled.entity } : {}),
        ...(handled.warnings && handled.warnings.length > 0
          ? { warnings: handled.warnings }
          : {}),
      };

      // Only cache terminal non-conflict outcomes so conflict resolutions can re-submit safely
      // and never replay stale conflicts from the idempotency ledger.
      if (
        result.status === "applied" ||
        result.status === "merged" ||
        result.status === "redirected"
      ) {
        await this.deps.syncRepo.saveAppliedMutation(workspaceId, {
          clientId: idempotencyClientKey,
          mutationId: envelope.mutationId,
          clientSeq: envelope.clientSeq,
          status: result.status,
          resultJson: JSON.stringify(result),
        });
      }

      return {
        result,
        mutated: handled.mutated,
      };
    });
  }

  /**
   * Resolves the seq the client must store on the settled replica entity.
   *
   * The client hashes `xxhash64(entityId:local.syncSeq)` into its local bucket checksums, and the
   * server hashes `xxhash64(entityId:sync_entity_checksums.entity_seq)`. Echoing the
   * workspace-global `currentSeq` (the last written row of the batch) is only accidentally correct
   * for single-entity mutations; multi-entity mutations such as `outline.batch` (N nodes + the
   * document) or `document.patch_meta` with backlink renames leave the returned entity with an
   * older seq, which makes bucket verification drift forever and never converge.
   */
  private async resolveResultSyncSeq(
    workspaceId: string,
    op: SyncMutationOp,
    handled: SyncOpHandledResult,
    fallbackCurrentSeq: number,
  ): Promise<number> {
    const entityType = RESULT_ENTITY_TYPE_BY_OP_KIND[op.kind];
    const entityId = handled.canonicalEntityId ?? handled.canonicalDocumentId;
    if (entityId !== undefined) {
      const entitySeq = await this.deps.syncRepo.getEntityChecksumSeq(
        asWorkspaceId(workspaceId),
        entityType,
        entityId,
      );
      if (entitySeq !== null) {
        return entitySeq;
      }
      if (entityType !== "document" && handled.canonicalDocumentId !== undefined) {
        const documentSeq = await this.deps.syncRepo.getEntityChecksumSeq(
          asWorkspaceId(workspaceId),
          "document",
          handled.canonicalDocumentId,
        );
        if (documentSeq !== null) {
          return documentSeq;
        }
      }
    }
    return fallbackCurrentSeq;
  }

  private dispatchOperation(
    principal: Principal,
    clientId: string,
    op: SyncMutationOp,
  ): Promise<SyncOpHandledResult> {
    switch (op.kind) {
      case "document.create":
      case "document.update_content":
      case "document.patch_meta":
      case "document.trash":
      case "document.restore":
      case "markdown_task.patch":
        return handleDocumentSyncOp(this.deps, principal, clientId, op);
      case "outline.batch":
      case "daily.append":
        return handleOutlineSyncOp(this.deps, principal, op);
      case "highlight.create":
      case "highlight.patch":
      case "highlight.delete":
      case "highlight_comment.create":
      case "highlight_comment.delete":
      case "space.upsert":
      case "space.archive":
      case "space.delete":
      case "space_property_schema.upsert":
      case "document_template.upsert":
      case "document_template.delete":
      case "saved_view.upsert":
      case "saved_view.delete":
      case "preferences.patch":
      case "pdf_annotation.upsert":
      case "pdf_annotation.delete":
      case "tag.upsert_meta":
      case "attachment.bind_document":
        return handleEntitySyncOp(this.deps, principal, op);
    }
  }
}
