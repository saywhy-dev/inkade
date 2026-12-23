import { eq } from "drizzle-orm";
import {
  ACTOR_TYPES,
  asWorkspaceId,
  computeGuidanceContentHash,
  CONTENT_TRUST_TIERS,
  DOCUMENT_KINDS,
  InkadeError,
  normalizeTagKey,
  parseDocumentOnceCached,
  type ActorType,
  type DocumentRecord,
  type DocumentStatus,
  type ParsedMarkdownDocument,
  type UpdateDocumentInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { documentTriage, documents } from "../../../../schema/sqlite.ts";
import type { UpdateDocumentOptions } from "./types.ts";
import {
  encodeOptionalJson,
  mergeReadingMinutesIntoSourceMetaJson,
  requireDocumentSync,
  requireSpaceSync,
} from "./document-helpers.ts";
import { hydrateDocumentRowSync } from "./document-hydrate.ts";
import { syncObjectRootTitleTrustSync } from "../../helpers/objects-root.ts";
import {
  addEntityTagsSync,
  assertDocumentSlugAvailableSync,
  assertExplicitDocumentSlugAvailableSync,
  loadTagsForEntitiesSync,
  nowIso,
  replaceEntityTagsSync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";

type DocumentRow = typeof documents.$inferSelect;

interface DocumentTriageValues {
  readonly archived: boolean;
  readonly snoozedUntil: string | null;
  readonly markedUnread: boolean;
  readonly noteMarkdown: string | null;
}

export interface DocumentUpdatePlan {
  readonly current: DocumentRow;
  readonly nextSpaceId: string;
  readonly nextTitle: string;
  readonly nextIcon: string | null;
  readonly nextDocStatus: DocumentStatus | null;
  readonly nextSlug: string;
  readonly nextMarkdown: string;
  readonly nextText: string;
  readonly nextExcerpt: string;
  readonly nextSourceUrl: string | null;
  readonly nextSourceMetaJson: string | null;
  readonly nextPropertiesJson: string | null;
  readonly nextPinned: boolean;
  readonly nextUnread: boolean;
  readonly nextAttestedAt: string | null;
  readonly nextAttestedBy: string | null;
  readonly nextAttestedHash: string | null;
  readonly nextVersion: number;
  readonly metadataChanged: boolean;
  readonly mdChanged: boolean;
  readonly tagsChanged: boolean;
  readonly triageChanged: boolean;
  readonly shouldRecordRevision: boolean;
  readonly parsedNext: ParsedMarkdownDocument | null;
  readonly triage: DocumentTriageValues | null;
  readonly actorType: ActorType;
  readonly ts: string;
}

function resolveNextTriage(
  ctx: SqliteRepoContext,
  documentId: string,
  input: UpdateDocumentInput,
): { readonly triage: DocumentTriageValues | null; readonly changed: boolean } {
  if (input.triage === undefined) return { triage: null, changed: false };
  const prev =
    ctx.db.select().from(documentTriage).where(eq(documentTriage.documentId, documentId)).get() ??
    null;
  const next: DocumentTriageValues = {
    archived: input.triage.archived ?? Boolean(prev?.archived ?? false),
    snoozedUntil:
      input.triage.snoozedUntil !== undefined
        ? input.triage.snoozedUntil
        : (prev?.snoozedUntil ?? null),
    markedUnread: input.triage.markedUnread ?? Boolean(prev?.markedUnread ?? false),
    noteMarkdown:
      input.triage.noteMarkdown !== undefined
        ? input.triage.noteMarkdown
        : (prev?.noteMarkdown ?? null),
  };
  const changed =
    next.archived !== Boolean(prev?.archived ?? false) ||
    next.snoozedUntil !== (prev?.snoozedUntil ?? null) ||
    next.markedUnread !== Boolean(prev?.markedUnread ?? false) ||
    next.noteMarkdown !== (prev?.noteMarkdown ?? null);
  return { triage: next, changed };
}

function resolveTagsChanged(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: UpdateDocumentInput,
): boolean {
  if (input.tags === undefined) return false;
  const currentTags =
    loadTagsForEntitiesSync(ctx.db, workspaceId, "document", [documentId]).get(documentId) ?? [];
  const currentKeys = new Set(currentTags.map(normalizeTagKey).filter((key) => key.length > 0));
  const nextKeys = new Set(input.tags.map(normalizeTagKey).filter((key) => key.length > 0));
  if (currentKeys.size !== nextKeys.size) return true;
  for (const key of nextKeys) {
    if (!currentKeys.has(key)) return true;
  }
  return false;
}

function resolveNextUnreadFlag(
  input: UpdateDocumentInput,
  current: DocumentRow,
  actorType: ActorType,
  mdChanged: boolean,
): boolean {
  if (input.unreadAgentUpdate !== undefined) return input.unreadAgentUpdate;
  if (actorType === ACTOR_TYPES.byKey.Agent && mdChanged) return true;
  return current.unreadAgentUpdate;
}

function resolveNextAttestation(
  current: DocumentRow,
  titleChanged: boolean,
  mdChanged: boolean,
  nextTitle: string,
  nextMarkdown: string,
  options: UpdateDocumentOptions | undefined,
): {
  readonly nextAttestedAt: string | null;
  readonly nextAttestedBy: string | null;
  readonly nextAttestedHash: string | null;
} {
  const nextTrustTier = options?.trustTier ?? current.trustTier;
  if (current.kind !== DOCUMENT_KINDS.byKey.Article || nextTrustTier !== CONTENT_TRUST_TIERS.byKey.OwnerAuthored || titleChanged || mdChanged) {
    return { nextAttestedAt: null, nextAttestedBy: null, nextAttestedHash: null };
  }
  const hasExplicitAttestation =
    options?.ownerAttestedAt !== undefined ||
    options?.ownerAttestedBy !== undefined ||
    options?.ownerAttestedHash !== undefined;
  if (hasExplicitAttestation) {
    const nextHash =
      options?.ownerAttestedHash !== undefined
        ? (options.ownerAttestedHash?.trim().toLowerCase() ?? null)
        : current.ownerAttestedHash;
    if (nextHash !== null && nextHash !== computeGuidanceContentHash(nextTitle, nextMarkdown)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "ownerAttestedHash does not match canonical guidance content hash",
      );
    }
    return {
      nextAttestedAt:
        options?.ownerAttestedAt !== undefined ? options.ownerAttestedAt : current.ownerAttestedAt,
      nextAttestedBy:
        options?.ownerAttestedBy !== undefined ? options.ownerAttestedBy : current.ownerAttestedBy,
      nextAttestedHash: nextHash,
    };
  }
  return {
    nextAttestedAt: current.ownerAttestedAt,
    nextAttestedBy: current.ownerAttestedBy,
    nextAttestedHash: current.ownerAttestedHash,
  };
}

function resolveMetadataChanged(
  plan: Omit<DocumentUpdatePlan, "metadataChanged" | "nextVersion" | "shouldRecordRevision">,
  options: UpdateDocumentOptions | undefined,
): boolean {
  const { current } = plan;
  return (
    plan.nextTitle !== current.title ||
    plan.nextIcon !== current.icon ||
    plan.nextDocStatus !== current.docStatus ||
    plan.nextSlug !== current.slug ||
    plan.nextSpaceId !== current.spaceId ||
    plan.mdChanged ||
    plan.nextSourceUrl !== current.sourceUrl ||
    plan.nextSourceMetaJson !== current.sourceMetaJson ||
    plan.nextPropertiesJson !== current.propertiesJson ||
    plan.nextPinned !== current.pinned ||
    plan.tagsChanged ||
    plan.triageChanged ||
    plan.nextUnread !== current.unreadAgentUpdate ||
    plan.nextAttestedHash !== current.ownerAttestedHash ||
    plan.nextAttestedBy !== current.ownerAttestedBy ||
    plan.nextAttestedAt !== current.ownerAttestedAt ||
    (options?.trustTier !== undefined && options.trustTier !== current.trustTier)
  );
}

/** Validates the expected version, target space, and resolves the full update plan. */
export function buildDocumentUpdatePlan(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: UpdateDocumentInput,
  options: UpdateDocumentOptions | undefined,
): DocumentUpdatePlan {
  const current = requireDocumentSync(ctx, workspaceId, documentId);
  if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
    throw new InkadeError(
      "VERSION_CONFLICT",
      `Version mismatch for document "${documentId}": expected ${input.expectedVersion}, actual ${current.version}`,
      { expectedVersion: input.expectedVersion, actualVersion: current.version },
    );
  }
  const nextSpaceId = input.spaceId ?? current.spaceId;
  if (input.spaceId && input.spaceId !== current.spaceId) {
    requireSpaceSync(ctx, workspaceId, input.spaceId);
  }

  const nextTitle = input.title ?? current.title;
  let nextSlug = current.slug;
  if (input.slug !== undefined) {
    nextSlug = assertExplicitDocumentSlugAvailableSync(
      ctx.sqlite,
      workspaceId,
      nextSpaceId,
      input.slug,
      documentId,
    );
  } else if (nextSpaceId !== current.spaceId) {
    assertDocumentSlugAvailableSync(
      ctx.sqlite,
      workspaceId,
      nextSpaceId,
      current.slug,
      documentId,
    );
  }
  const nextMarkdown = input.contentMarkdown ?? current.contentMarkdown;
  const titleChanged = input.title !== undefined && nextTitle !== current.title;
  const mdChanged =
    input.contentMarkdown !== undefined && nextMarkdown !== current.contentMarkdown;
  const parsedNext =
    mdChanged || input.tags !== undefined
      ? (options?.parsedDocument ?? parseDocumentOnceCached(nextMarkdown))
      : null;
  const actorType: ActorType = options?.actorType ?? "human";
  const nextUnread = resolveNextUnreadFlag(input, current, actorType, mdChanged);
  const { triage, changed: triageChanged } = resolveNextTriage(ctx, documentId, input);
  const attestation = resolveNextAttestation(
    current,
    titleChanged,
    mdChanged,
    nextTitle,
    nextMarkdown,
    options,
  );

  const base = {
    current,
    nextSpaceId,
    nextTitle,
    nextIcon: input.icon !== undefined ? input.icon : current.icon,
    nextDocStatus: input.docStatus !== undefined ? input.docStatus : current.docStatus,
    nextSlug,
    nextMarkdown,
    nextText: mdChanged && parsedNext ? parsedNext.plainText : current.contentText,
    nextExcerpt: mdChanged && parsedNext ? parsedNext.excerpt : current.excerpt,
    nextSourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : current.sourceUrl,
    nextSourceMetaJson:
      mdChanged || input.sourceMeta !== undefined
        ? mergeReadingMinutesIntoSourceMetaJson(
            current.kind,
            nextMarkdown,
            encodeOptionalJson(input.sourceMeta, current.sourceMetaJson),
          )
        : current.sourceMetaJson,
    nextPropertiesJson: encodeOptionalJson(input.properties, current.propertiesJson),
    nextPinned: input.pinned ?? current.pinned,
    nextUnread,
    ...attestation,
    mdChanged,
    tagsChanged: resolveTagsChanged(ctx, workspaceId, documentId, input),
    triageChanged,
    parsedNext,
    triage,
    actorType,
    ts: nowIso(),
  };
  const metadataChanged = resolveMetadataChanged(base, options);
  return {
    ...base,
    metadataChanged,
    nextVersion: metadataChanged ? current.version + 1 : current.version,
    shouldRecordRevision: mdChanged && !options?.skipRevision,
  };
}

/** Applies the plan's document columns (+ optional triage upsert) inside the caller's tx. */
export function persistDocumentUpdateSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  plan: DocumentUpdatePlan,
  options: UpdateDocumentOptions | undefined,
): void {
  ctx.db
    .update(documents)
    .set({
      spaceId: plan.nextSpaceId,
      title: plan.nextTitle,
      icon: plan.nextIcon,
      docStatus: plan.nextDocStatus,
      slug: plan.nextSlug,
      contentMarkdown: plan.nextMarkdown,
      contentText: plan.nextText,
      excerpt: plan.nextExcerpt,
      sourceUrl: plan.nextSourceUrl,
      sourceMetaJson: plan.nextSourceMetaJson,
      propertiesJson: plan.nextPropertiesJson,
      ...(options?.trustTier !== undefined ? { trustTier: options.trustTier } : {}),
      ownerAttestedAt: plan.nextAttestedAt,
      ownerAttestedBy: plan.nextAttestedBy,
      ownerAttestedHash: plan.nextAttestedHash,
      version: plan.nextVersion,
      pinned: plan.nextPinned,
      unreadAgentUpdate: plan.nextUnread,
      lastEditedByType: plan.actorType,
      updatedAt: plan.ts,
    })
    .where(eq(documents.id, documentId))
    .run();
  // Read post-update attestation columns so triggers like `trg_documents_invalidate_guidance_on_trust_drop`
  // stay in lockstep with `objects`.
  const postDoc = ctx.db
    .select({
      ownerAttestedAt: documents.ownerAttestedAt,
      ownerAttestedBy: documents.ownerAttestedBy,
      ownerAttestedHash: documents.ownerAttestedHash,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .get();
  syncObjectRootTitleTrustSync(
    ctx.db,
    asWorkspaceId(workspaceId),
    CORE_ENTITY_TYPES.byKey.Document,
    documentId,
    {
      title: plan.nextTitle,
      summary: plan.nextExcerpt,
      icon: plan.nextIcon,
      trustTier: options?.trustTier ?? plan.current.trustTier,
      ownerAttestedAt: postDoc ? postDoc.ownerAttestedAt : plan.nextAttestedAt,
      ownerAttestedBy: postDoc ? postDoc.ownerAttestedBy : plan.nextAttestedBy,
      ownerAttestedHash: postDoc ? postDoc.ownerAttestedHash : plan.nextAttestedHash,
      version: plan.nextVersion,
    },
    plan.ts,
  );
  if (!plan.triage) return;
  const values = { ...plan.triage, documentId, workspaceId, updatedAt: plan.ts };
  ctx.db
    .insert(documentTriage)
    .values(values)
    .onConflictDoUpdate({
      target: documentTriage.documentId,
      set: {
        archived: plan.triage.archived,
        snoozedUntil: plan.triage.snoozedUntil,
        markedUnread: plan.triage.markedUnread,
        noteMarkdown: plan.triage.noteMarkdown,
        updatedAt: plan.ts,
      },
    })
    .run();
}

/** Resolves the post-update tag list (explicit replace / inline merge / unchanged). */
export function resolveSavedTagsSync(
  ctx: SqliteRepoContext,
  documentId: string,
  input: UpdateDocumentInput,
  plan: DocumentUpdatePlan,
): readonly string[] {
  const inlineTags = plan.parsedNext?.inlineTags ?? [];
  const workspaceId = plan.current.workspaceId;
  if (input.tags !== undefined) {
    return replaceEntityTagsSync(ctx, {
      workspaceId,
      spaceId: plan.nextSpaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      tags: [...input.tags, ...inlineTags],
    });
  }
  if (plan.mdChanged && inlineTags.length > 0) {
    return addEntityTagsSync(ctx, {
      workspaceId,
      spaceId: plan.nextSpaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
      tags: inlineTags,
    });
  }
  return loadTagsForEntitiesSync(ctx.db, workspaceId, "document", [documentId]).get(documentId) ?? [];
}

/** Re-hydrates the persisted document with the freshly resolved tag list. */
export function reloadUpdatedDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  savedTags: readonly string[],
): DocumentRecord {
  return hydrateDocumentRowSync(
    ctx,
    requireDocumentSync(ctx, workspaceId, documentId),
    savedTags,
  );
}
