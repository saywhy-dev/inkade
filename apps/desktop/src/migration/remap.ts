import {
  ID_PREFIXES,
  asSpaceId,
  createClientDeterministicId,
  isSystemSpaceId,
} from "@inkade/core";
import type {
  CanonicalFilterRule,
  DocumentRecord,
  OutlineNode,
  PropertyFieldDefinition,
  SavedViewFilter,
  Space,
} from "@inkade/core";
import type {
  MutableMigrationState,
  PulledWorkspaceBundle,
} from "./types.ts";

type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];

function allocateNonCollidingId<P extends IdPrefix>(
  prefix: P,
  usedIds: Set<string>,
): string {
  for (;;) {
    const candidate = createClientDeterministicId(prefix);
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

function resolveUniqueSpaceSlug(desiredSlug: string, usedSlugs: Set<string>): string {
  const base = desiredSlug.trim() || "space";
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-imported-${suffix}`;
    if (!usedSlugs.has(candidate)) {
      usedSlugs.add(candidate);
      return candidate;
    }
  }
  const fallback = `${base}-${Date.now()}`;
  usedSlugs.add(fallback);
  return fallback;
}

export function topologicallySortSpaces(spaces: readonly Space[]): Space[] {
  const byId = new Map<string, Space>();
  for (const space of spaces) {
    byId.set(space.id, space);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: Space[] = [];

  const visit = (space: Space): void => {
    if (visited.has(space.id) || visiting.has(space.id)) return;
    visiting.add(space.id);
    if (space.parentId) {
      const parent = byId.get(space.parentId);
      if (parent) {
        visit(parent);
      }
    }
    visiting.delete(space.id);
    visited.add(space.id);
    sorted.push(space);
  };

  for (const space of spaces) {
    visit(space);
  }
  return sorted;
}

export function topologicallySortOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  const byId = new Map<string, OutlineNode>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: OutlineNode[] = [];

  const visit = (node: OutlineNode): void => {
    if (visited.has(node.id) || visiting.has(node.id)) return;
    visiting.add(node.id);
    if (node.parentNodeId) {
      const parent = byId.get(node.parentNodeId);
      if (parent) {
        visit(parent);
      }
    }
    if (node.mirrorOfNodeId) {
      const mirrorTarget = byId.get(node.mirrorOfNodeId);
      if (mirrorTarget) {
        visit(mirrorTarget);
      }
    }
    visiting.delete(node.id);
    visited.add(node.id);
    sorted.push(node);
  };

  for (const node of nodes) {
    visit(node);
  }
  return sorted;
}

function mapFilterRulesSpaceIds(
  rules: readonly CanonicalFilterRule[] | undefined,
  idMap: ReadonlyMap<string, string>,
): CanonicalFilterRule[] | undefined {
  if (!rules) return undefined;
  return rules.map((rule) =>
    rule.dimId === "space"
      ? { ...rule, values: rule.values.map((val) => idMap.get(val) ?? val) }
      : rule,
  );
}

export function mapSavedViewFilter(
  filter: SavedViewFilter,
  idMap: ReadonlyMap<string, string>,
): SavedViewFilter {
  const remappedSpaceId = filter.spaceId
    ? asSpaceId(idMap.get(filter.spaceId) ?? filter.spaceId)
    : undefined;
  const remappedRules = mapFilterRulesSpaceIds(filter.rules, idMap);
  const remappedTaskRules = mapFilterRulesSpaceIds(filter.taskFilter?.rules, idMap);
  const remappedTaskFilter = filter.taskFilter
    ? {
        ...filter.taskFilter,
        ...(filter.taskFilter.spaceId !== undefined
          ? { spaceId: asSpaceId(idMap.get(filter.taskFilter.spaceId) ?? filter.taskFilter.spaceId) }
          : {}),
        ...(remappedTaskRules !== undefined ? { rules: remappedTaskRules } : {}),
      }
    : undefined;
  return {
    ...filter,
    ...(remappedSpaceId !== undefined ? { spaceId: remappedSpaceId } : {}),
    ...(remappedRules !== undefined ? { rules: remappedRules } : {}),
    ...(remappedTaskFilter !== undefined ? { taskFilter: remappedTaskFilter } : {}),
  };
}

export function mapSchemaFields(
  fields: readonly PropertyFieldDefinition[],
): readonly PropertyFieldDefinition[] {
  return fields.map((field) => ({ ...field }));
}

interface RemoteCollisionIndex {
  readonly usedRemoteIds: Set<string>;
  readonly usedRemoteSpaceSlugs: Set<string>;
  readonly remoteSystemSpace: Space | undefined;
  readonly remoteDailyByDate: Map<string, DocumentRecord>;
  readonly remoteTasksInbox: DocumentRecord | null;
}

function collectRemoteCollisionIndex(remoteBundle: PulledWorkspaceBundle): RemoteCollisionIndex {
  const usedRemoteIds = new Set<string>();
  const registerRemoteIds = (items: readonly { readonly id: string }[]): void => {
    for (const item of items) {
      usedRemoteIds.add(item.id);
    }
  };
  registerRemoteIds(remoteBundle.spaces);
  registerRemoteIds(remoteBundle.spacePropertySchemas);
  registerRemoteIds(remoteBundle.templates);
  registerRemoteIds(remoteBundle.documents);
  registerRemoteIds(remoteBundle.outlineNodes);
  registerRemoteIds(remoteBundle.highlights);
  registerRemoteIds(remoteBundle.highlightComments);
  registerRemoteIds(remoteBundle.savedViews);
  registerRemoteIds(remoteBundle.attachments);

  const remoteDailyByDate = new Map<string, DocumentRecord>();
  let remoteTasksInbox: DocumentRecord | null = null;
  for (const remoteDoc of remoteBundle.documents) {
    if (remoteDoc.trashedAt !== null) continue;
    if (remoteDoc.dailyDate) {
      remoteDailyByDate.set(remoteDoc.dailyDate, remoteDoc);
    }
    if (remoteDoc.visibility === "tasks_inbox") {
      remoteTasksInbox = remoteDoc;
    }
  }

  return {
    usedRemoteIds,
    usedRemoteSpaceSlugs: new Set<string>(remoteBundle.spaces.map((s) => s.slug)),
    remoteSystemSpace: remoteBundle.spaces.find((s) => isSystemSpaceId(s.id)),
    remoteDailyByDate,
    remoteTasksInbox,
  };
}

class CollisionIdAllocator {
  constructor(
    private readonly usedIds: Set<string>,
    private readonly state: MutableMigrationState,
  ) {}

  allocate(oldId: string, prefix: IdPrefix): string {
    const existing = this.state.idMap.get(oldId);
    if (existing) {
      this.usedIds.add(existing);
      return existing;
    }
    if (this.usedIds.has(oldId)) {
      const freshId = allocateNonCollidingId(prefix, this.usedIds);
      this.state.idMap.set(oldId, freshId);
      return freshId;
    }
    this.usedIds.add(oldId);
    return oldId;
  }
}

export interface MergeCollisionPlan {
  readonly spaceSlugByLocalId: Map<string, string>;
  readonly skipSpaceIds: Set<string>;
  readonly skipCreateDocumentIds: Set<string>;
}

export function buildMergeCollisionIdMap(
  localBundle: PulledWorkspaceBundle,
  remoteBundle: PulledWorkspaceBundle,
  state: MutableMigrationState,
  warnings: string[],
): MergeCollisionPlan {
  const index = collectRemoteCollisionIndex(remoteBundle);
  const allocator = new CollisionIdAllocator(index.usedRemoteIds, state);
  const spaceSlugByLocalId = new Map<string, string>();
  const skipSpaceIds = new Set<string>();
  const skipCreateDocumentIds = new Set<string>();

  for (const space of localBundle.spaces) {
    if (isSystemSpaceId(space.id) && index.remoteSystemSpace) {
      if (space.id !== index.remoteSystemSpace.id) {
        state.idMap.set(space.id, index.remoteSystemSpace.id);
      }
      skipSpaceIds.add(space.id);
      spaceSlugByLocalId.set(space.id, index.remoteSystemSpace.slug);
      continue;
    }
    allocator.allocate(space.id, ID_PREFIXES.space);
    spaceSlugByLocalId.set(
      space.id,
      resolveUniqueSpaceSlug(space.slug, index.usedRemoteSpaceSlugs),
    );
  }

  for (const schema of localBundle.spacePropertySchemas) {
    allocator.allocate(schema.id, ID_PREFIXES.spacePropertySchema);
  }
  for (const tpl of localBundle.templates) {
    allocator.allocate(tpl.id, ID_PREFIXES.template);
  }

  for (const doc of localBundle.documents) {
    if (doc.trashedAt !== null) continue;
    const remoteDaily = doc.dailyDate ? index.remoteDailyByDate.get(doc.dailyDate) : undefined;
    const remoteSingleton =
      remoteDaily ??
      (doc.visibility === "tasks_inbox" ? index.remoteTasksInbox ?? undefined : undefined);

    if (remoteSingleton) {
      state.redirectedDocuments.set(doc.id, remoteSingleton.id);
      if (doc.id !== remoteSingleton.id) {
        state.idMap.set(doc.id, remoteSingleton.id);
      }
      skipCreateDocumentIds.add(doc.id);
      warnings.push(
        `Colliding singleton document "${doc.title || doc.dailyDate || doc.id}" merged into existing remote document ${remoteSingleton.id}.`,
      );
      continue;
    }
    allocator.allocate(doc.id, ID_PREFIXES.document);
  }

  for (const node of localBundle.outlineNodes) {
    if (node.deletedAt !== null) continue;
    allocator.allocate(node.id, ID_PREFIXES.outlineNode);
  }
  for (const hl of localBundle.highlights) {
    allocator.allocate(hl.id, ID_PREFIXES.highlight);
  }
  for (const comment of localBundle.highlightComments) {
    allocator.allocate(comment.id, ID_PREFIXES.highlightComment);
  }
  for (const view of localBundle.savedViews) {
    allocator.allocate(view.id, ID_PREFIXES.savedView);
  }
  for (const att of localBundle.attachments) {
    allocator.allocate(att.id, ID_PREFIXES.attachment);
  }

  return {
    spaceSlugByLocalId,
    skipSpaceIds,
    skipCreateDocumentIds,
  };
}
