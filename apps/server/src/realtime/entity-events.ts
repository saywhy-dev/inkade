import type {
  ActorType,
  DocumentId,
  DocumentKind,
  HighlightId,
  InkadeEntityChangeAction,
  InkadeEntityKind,
  PublishableInkadeEvent,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import type { SseHub } from "./sse-hub.ts";

/**
 * Single source of truth for `entity.changed` SSE envelopes.
 *
 * The three scope-carrying fields (`spaceId`, `documentKind`, `tags`) are structural
 * requirements of the builders below: `isEventVisibleToScope` denies a subscriber whose
 * token scope does not cover them, so a publisher that forgets one silently either
 * leaks or drops the event. Typing them as required makes that a compile error.
 */

/** Document identity every document-scoped event must carry for scope filtering. */
export interface EntityDocumentRef {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly tags: readonly string[];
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
  readonly relatedDocumentId?: DocumentId | null | undefined;
  readonly highlightId?: HighlightId | null | undefined;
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
    ...(change.relatedDocumentId !== undefined
      ? { relatedDocumentId: change.relatedDocumentId }
      : {}),
    ...(change.highlightId !== undefined ? { highlightId: change.highlightId } : {}),
    ...(change.meta !== undefined ? { meta: change.meta } : {}),
  };
}

/** Envelope for an entity that belongs to a document (document, outline, binding, …). */
export function documentEntityChanged(
  actor: EntityChangeActor,
  doc: EntityDocumentRef,
  change: EntityChange,
): EntityChangedEvent {
  return {
    type: "entity.changed",
    workspaceId: actor.workspaceId,
    spaceId: doc.spaceId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: actor.actorType,
    payload: toPayload(change),
  };
}

/**
 * Envelope for an entity that belongs to a space but to no document (space, briefing job).
 * `null` is only for space-template schemas, which are workspace-wide.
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
    ...(change.documentId !== undefined ? { documentId: change.documentId } : {}),
    actorType: actor.actorType,
    payload: toPayload(change),
  };
}

/** Envelope for a workspace-scoped entity (token, preferences, template, saved view, …). */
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

export function publishDocumentEntityChanged(
  sseHub: EntityChangedPublisher,
  actor: EntityChangeActor,
  doc: EntityDocumentRef,
  change: EntityChange,
): void {
  sseHub.publish(documentEntityChanged(actor, doc, change));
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
