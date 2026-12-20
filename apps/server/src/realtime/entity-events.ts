import type {
  ActorType,
  ContentTrustTier,
  DocumentId,
  DocumentKind,
  EntityRef,
  OpenEntityType,
  InkadeEntityChangeAction,
  InkadeEntityKind,
  ProjectId,
  PublishableInkadeEvent,
  SpaceId,
  TaskId,
  WorkspaceId,
} from "@inkade/core";
import type { SseHub } from "./sse-hub.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

/**
 * Single source of truth for `entity.changed` SSE envelopes.
 *
 * Every entity-scoped event carries `{ spaceId, entityType, entityId, tags }` so
 * `isEventVisibleToScope` enforces `spaceIds`, `allowedEntityTypes`, and `tagAllowlist` fail-closed.
 */

/** Document identity every document-scoped event must carry for scope filtering. */
export interface EntityDocumentRef {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly tags: readonly string[];
  readonly trustTier?: ContentTrustTier | undefined;
}

/** Generic entity identity for task/project/comment/custom entity SSE events. */
export interface EntityScopeRef {
  readonly entityType: OpenEntityType;
  readonly id: string;
  readonly spaceId: SpaceId | null;
  readonly entitySubtype?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
}

/** The two principal fields an envelope needs; lets a caller override the actor type. */
export interface EntityChangeActor {
  readonly workspaceId: WorkspaceId;
  readonly actorType: ActorType;
}

export interface EntityChange {
  readonly entity: InkadeEntityKind;
  readonly action: InkadeEntityChangeAction;
  readonly entityId?: string | null | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly target?: EntityRef | null | undefined;
  readonly relatedDocumentId?: DocumentId | null | undefined;
  readonly taskId?: TaskId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
  /** Only read by the space/workspace builders; document events always use `doc.id`. */
  readonly documentId?: DocumentId | undefined;
}

export type EntityChangedEvent = PublishableInkadeEvent<"entity.changed">;
export type EntityChangedPublisher = Pick<SseHub, "publish">;

function toPayload(change: EntityChange): EntityChangedEvent["payload"] {
  return {
    entity: change.entity,
    action: change.action,
    ...(change.entityId !== undefined ? { entityId: change.entityId } : {}),
    ...(change.entitySubtype !== undefined ? { entitySubtype: change.entitySubtype } : {}),
    ...(change.target !== undefined ? { target: change.target } : {}),
    ...(change.relatedDocumentId !== undefined
      ? { relatedDocumentId: change.relatedDocumentId }
      : {}),
    ...(change.taskId !== undefined ? { taskId: change.taskId } : {}),
    ...(change.projectId !== undefined ? { projectId: change.projectId } : {}),
    ...(change.meta !== undefined ? { meta: change.meta } : {}),
  };
}

/** Generic multi-entity event envelope builder carrying complete scope tuple. */
export function entityChanged(
  actor: EntityChangeActor,
  ref: EntityScopeRef,
  change: EntityChange,
): EntityChangedEvent {
  return {
    type: "entity.changed",
    workspaceId: actor.workspaceId,
    spaceId: ref.spaceId,
    entityType: ref.entityType,
    entityId: ref.id,
    ...(ref.tags !== undefined ? { tags: ref.tags } : {}),
    ...(ref.trustTier !== undefined ? { trustTier: ref.trustTier } : {}),
    actorType: actor.actorType,
    payload: {
      ...toPayload(change),
      entityId: change.entityId ?? ref.id,
      ...(ref.entitySubtype !== undefined && change.entitySubtype === undefined
        ? { entitySubtype: ref.entitySubtype }
        : {}),
      ...(change.target === undefined
        ? { target: { entityType: ref.entityType, entityId: ref.id } }
        : {}),
    },
  };
}

/** Optional envelope override for document-scoped child entities (such as `outline_node`). */
export interface DocumentEntityEventOptions {
  readonly entityType?: "document" | "outline_node" | undefined;
  readonly entityId?: string | null | undefined;
}

/** Envelope for an entity that belongs to a document (document, outline, binding, …). */
export function documentEntityChanged(
  actor: EntityChangeActor,
  doc: EntityDocumentRef,
  change: EntityChange,
  options?: DocumentEntityEventOptions,
): EntityChangedEvent {
  const entityType = options?.entityType ?? "document";
  const entityId =
    options?.entityId ??
    (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && change.entityId ? change.entityId : doc.id);
  return {
    type: "entity.changed",
    workspaceId: actor.workspaceId,
    spaceId: doc.spaceId,
    entityType,
    entityId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    ...(doc.trustTier !== undefined ? { trustTier: doc.trustTier } : {}),
    actorType: actor.actorType,
    payload: toPayload(change),
  };
}

/**
 * Envelope for an entity that belongs to a space but to no document (space, briefing job).
 * `null` is only for workspace-wide objects such as token/preferences/global templates.
 */
export function spaceEntityChanged(
  actor: EntityChangeActor,
  spaceId: SpaceId | null,
  change: EntityChange,
): EntityChangedEvent {
  return {
    type: "entity.changed",
    workspaceId: actor.workspaceId,
    spaceId,
    entityType: "space",
    ...(change.entityId ? { entityId: change.entityId } : {}),
    ...(change.documentId !== undefined ? { documentId: change.documentId } : {}),
    actorType: actor.actorType,
    payload: toPayload(change),
  };
}

/** Envelope for a workspace-scoped entity (template, preferences, saved view, …). */
export function workspaceEntityChanged(
  actor: EntityChangeActor,
  change: EntityChange,
): EntityChangedEvent {
  return {
    type: "entity.changed",
    workspaceId: actor.workspaceId,
    spaceId: null,
    ...(change.documentId !== undefined ? { documentId: change.documentId } : {}),
    actorType: actor.actorType,
    payload: toPayload(change),
  };
}

export function publishEntityChanged(
  sseHub: EntityChangedPublisher,
  actor: EntityChangeActor,
  ref: EntityScopeRef,
  change: EntityChange,
): void {
  sseHub.publish(entityChanged(actor, ref, change));
}

export function publishDocumentEntityChanged(
  sseHub: EntityChangedPublisher,
  actor: EntityChangeActor,
  doc: EntityDocumentRef,
  change: EntityChange,
  options?: DocumentEntityEventOptions,
): void {
  sseHub.publish(documentEntityChanged(actor, doc, change, options));
}

export function publishSpaceEntityChanged(
  sseHub: EntityChangedPublisher,
  actor: EntityChangeActor,
  spaceId: SpaceId | null,
  change: EntityChange,
): void {
  sseHub.publish(spaceEntityChanged(actor, spaceId, change));
}

export function publishWorkspaceEntityChanged(
  sseHub: EntityChangedPublisher,
  actor: EntityChangeActor,
  change: EntityChange,
): void {
  sseHub.publish(workspaceEntityChanged(actor, change));
}
