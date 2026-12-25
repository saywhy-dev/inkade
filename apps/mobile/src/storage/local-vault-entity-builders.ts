import {
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
  PROJECT_STATUSES,
  stripMarkdownToPlainText,
  type DocumentKind,
  type DocumentTriageState,
  type DocumentVisibility,
  type EntityLinkReanchorStatus,
  type OpenEntityType,
  type ProjectStatus,
  type TaskRecurrenceMode,
  type TaskScheduleSlot,
  type TaskSourceKind,
} from "@inkade/core";
import {
  readNumOr,
  readNumOrNull,
  readPlainRecordOrNull,
  readStr,
  readStrOrEmpty,
} from "./local-vault-record-readers.ts";
import { readTagsFromData } from "./local-vault-sqlite-ops.ts";

export interface LocalVaultSpaceInput {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly parentId?: string | null | undefined;
  readonly icon?: string | null | undefined;
  readonly color?: string | null | undefined;
  readonly defaultKind?: DocumentKind | null | undefined;
  readonly guidanceDocId?: string | null | undefined;
  readonly sortOrder?: number | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly workspaceId?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultDocumentInput {
  readonly id: string;
  readonly spaceId: string;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly slug?: string | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly contentText?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly aliases?: readonly string[] | undefined;
  readonly docStatus?: string | null | undefined;
  readonly dailyDate?: string | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly icon?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | undefined;
  readonly sourceMeta?: Record<string, unknown> | null | undefined;
  readonly triage?: DocumentTriageState | null | undefined;
  readonly readingMinutes?: number | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultTaskInput {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly statusId?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly milestoneId?: string | null | undefined;
  readonly parentTaskId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dueTimeMin?: number | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly timezone?: string | undefined;
  readonly recurrenceRule?: string | null | undefined;
  readonly recurrenceMode?: TaskRecurrenceMode | undefined;
  readonly estimate?: number | null | undefined;
  readonly assigneeId?: string | null | undefined;
  readonly sourceKind?: TaskSourceKind | undefined;
  readonly priority?: string | undefined;
  readonly orderKey?: string | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultProjectInput {
  readonly id: string;
  readonly spaceId: string;
  readonly name?: string | undefined;
  /** @deprecated Prefer `name`; kept for backward compatibility with existing callers. */
  readonly title?: string | undefined;
  readonly slug?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly color?: string | null | undefined;
  readonly status?: ProjectStatus | "active" | undefined;
  /** @deprecated Prefer `status`; kept for backward compatibility with existing callers. */
  readonly statusId?: ProjectStatus | "active" | "archived" | undefined;
  readonly leadId?: string | null | undefined;
  readonly descriptionDocId?: string | null | undefined;
  readonly guidanceDocId?: string | null | undefined;
  readonly startDate?: string | null | undefined;
  readonly targetDate?: string | null | undefined;
  readonly summary?: string | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | null | undefined;
  readonly sortOrder?: number | undefined;
  readonly orderKey?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultCustomObjectInput {
  readonly entityType: OpenEntityType;
  readonly id: string;
  readonly spaceId: string | null;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly data: Readonly<Record<string, unknown>>;
  readonly tags?: readonly string[] | undefined;
  readonly coverBlobId?: string | null | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultEntityLinkInput {
  readonly id: string;
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: string;
  readonly dstType: OpenEntityType;
  readonly dstId: string | null;
  readonly dstSpaceId?: string | null | undefined;
  readonly relationKind: string;
  readonly label?: string | undefined;
  readonly anchor?: Readonly<Record<string, unknown>> | null | undefined;
  readonly reanchorStatus?: EntityLinkReanchorStatus | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

function preserveOrOverwrite<T>(provided: T | undefined, fallback: T): T {
  return provided !== undefined ? provided : fallback;
}

function normalizeLocalVaultProjectStatus(raw: string | null | undefined): ProjectStatus {
  if (raw === "active") return PROJECT_STATUSES.byKey.InProgress;
  if (raw && PROJECT_STATUSES.is(raw)) return raw;
  return PROJECT_STATUSES.byKey.InProgress;
}

export function buildLocalVaultSpaceData(
  prev: Record<string, unknown>,
  input: LocalVaultSpaceInput,
  nowIso: string,
): Record<string, unknown> {
  const workspaceId = input.workspaceId ?? readStr(prev, "workspaceId");
  return {
    ...prev,
    id: input.id,
    slug: input.slug,
    name: input.name,
    ...(workspaceId ? { workspaceId } : {}),
    parentId: preserveOrOverwrite(input.parentId, readStr(prev, "parentId")),
    icon: preserveOrOverwrite(input.icon, readStr(prev, "icon")),
    color: preserveOrOverwrite(input.color, readStr(prev, "color")),
    defaultKind: preserveOrOverwrite(input.defaultKind, readStr(prev, "defaultKind")),
    guidanceDocId: preserveOrOverwrite(input.guidanceDocId, readStr(prev, "guidanceDocId")),
    sortOrder: input.sortOrder !== undefined ? input.sortOrder : readNumOr(prev, "sortOrder", 0),
    archivedAt: preserveOrOverwrite(input.archivedAt, readStr(prev, "archivedAt")),
    createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
    updatedAt: nowIso,
  };
}

export function buildLocalVaultDocumentData(
  prev: Record<string, unknown>,
  input: LocalVaultDocumentInput,
  nowIso: string,
): Record<string, unknown> {
  const markdown = input.contentMarkdown ?? readStrOrEmpty(prev, "contentMarkdown");
  const text = input.contentText ?? stripMarkdownToPlainText(markdown);
  const tags = input.tags ? [...input.tags] : readTagsFromData(prev);
  const trashedAt = preserveOrOverwrite(input.trashedAt, readStr(prev, "trashedAt"));
  const visibility =
    input.visibility ?? readStr(prev, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User;
  const prevAliases = Array.isArray(prev["aliases"]) ? (prev["aliases"] as unknown[]) : [];
  const prevProps = readPlainRecordOrNull(prev["properties"]);
  let properties: Readonly<Record<string, unknown>> = {};
  if (input.properties !== undefined) {
    properties = input.properties;
  } else if (prevProps !== null) {
    properties = prevProps;
  }
  const data: Record<string, unknown> = {
    ...prev,
    id: input.id,
    spaceId: input.spaceId,
    kind: input.kind,
    title: input.title,
    slug: input.slug ?? readStr(prev, "slug") ?? input.id,
    contentMarkdown: markdown,
    contentText: text,
    tags,
    aliases: input.aliases ? [...input.aliases] : prevAliases,
    docStatus: preserveOrOverwrite(input.docStatus, readStr(prev, "docStatus")),
    dailyDate: preserveOrOverwrite(input.dailyDate, readStr(prev, "dailyDate")),
    sourceUrl: preserveOrOverwrite(input.sourceUrl, readStr(prev, "sourceUrl")),
    icon: preserveOrOverwrite(input.icon, readStr(prev, "icon")),
    pinned: input.pinned ?? prev["pinned"] === true,
    visibility,
    trustTier: "owner_authored",
    properties,
    trashedAt,
    createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
    updatedAt: nowIso,
  };
  if (input.sourceMeta !== undefined) {
    data.sourceMeta = input.sourceMeta;
  } else if (isPlainRecord(prev["sourceMeta"])) {
    data.sourceMeta = prev["sourceMeta"];
  } else {
    data.sourceMeta = null;
  }
  if (input.triage !== undefined) {
    data.triage = input.triage;
  } else if (isPlainRecord(prev["triage"])) {
    data.triage = prev["triage"];
  } else {
    data.triage = null;
  }
  if (input.readingMinutes !== undefined) {
    data.readingMinutes = input.readingMinutes;
  } else if (typeof prev["readingMinutes"] === "number") {
    data.readingMinutes = prev["readingMinutes"];
  }
  return data;
}

export function buildLocalVaultTaskData(
  prev: Record<string, unknown>,
  input: LocalVaultTaskInput,
  nowIso: string,
): Record<string, unknown> {
  const descriptionMarkdown =
    input.descriptionMarkdown !== undefined
      ? input.descriptionMarkdown
      : readStrOrEmpty(prev, "descriptionMarkdown");
  const descriptionText =
    input.descriptionMarkdown !== undefined
      ? stripMarkdownToPlainText(descriptionMarkdown)
      : (readStr(prev, "descriptionText") ?? stripMarkdownToPlainText(descriptionMarkdown));
  return {
    ...prev,
    id: input.id,
    spaceId: input.spaceId,
    title: input.title,
    statusId: input.statusId ?? readStr(prev, "statusId") ?? "todo",
    projectId: preserveOrOverwrite(input.projectId, readStr(prev, "projectId")),
    milestoneId: preserveOrOverwrite(input.milestoneId, readStr(prev, "milestoneId")),
    parentTaskId: preserveOrOverwrite(input.parentTaskId, readStr(prev, "parentTaskId")),
    dueDate: preserveOrOverwrite(input.dueDate, readStr(prev, "dueDate")),
    dueTimeMin: preserveOrOverwrite(input.dueTimeMin, readNumOrNull(prev, "dueTimeMin")),
    scheduledDate: preserveOrOverwrite(input.scheduledDate, readStr(prev, "scheduledDate")),
    scheduledEndDate: preserveOrOverwrite(
      input.scheduledEndDate,
      readStr(prev, "scheduledEndDate"),
    ),
    scheduledSlot: preserveOrOverwrite(input.scheduledSlot, readStr(prev, "scheduledSlot")),
    scheduledStartMin: preserveOrOverwrite(
      input.scheduledStartMin,
      readNumOrNull(prev, "scheduledStartMin"),
    ),
    durationMin: preserveOrOverwrite(input.durationMin, readNumOrNull(prev, "durationMin")),
    timezone: input.timezone ?? readStr(prev, "timezone") ?? "UTC",
    recurrenceRule: preserveOrOverwrite(input.recurrenceRule, readStr(prev, "recurrenceRule")),
    recurrenceMode: input.recurrenceMode ?? readStr(prev, "recurrenceMode") ?? "completion",
    estimate: preserveOrOverwrite(input.estimate, readNumOrNull(prev, "estimate")),
    assigneeId: preserveOrOverwrite(input.assigneeId, readStr(prev, "assigneeId")),
    sourceKind: input.sourceKind ?? readStr(prev, "sourceKind") ?? "native",
    priority: input.priority ?? readStr(prev, "priority") ?? "none",
    orderKey: input.orderKey ?? readStr(prev, "orderKey") ?? "a0",
    descriptionMarkdown,
    descriptionText,
    properties: preserveOrOverwrite(input.properties, readPlainRecordOrNull(prev["properties"])),
    tags: input.tags ? [...input.tags] : readTagsFromData(prev),
    completedAt: preserveOrOverwrite(input.completedAt, readStr(prev, "completedAt")),
    canceledAt: preserveOrOverwrite(input.canceledAt, readStr(prev, "canceledAt")),
    trashedAt: preserveOrOverwrite(input.trashedAt, readStr(prev, "trashedAt")),
    createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
    updatedAt: nowIso,
  };
}

export function buildLocalVaultProjectData(
  prev: Record<string, unknown>,
  input: LocalVaultProjectInput,
  nowIso: string,
): Record<string, unknown> {
  const name =
    input.name ?? input.title ?? readStr(prev, "name") ?? readStr(prev, "title") ?? input.id;
  const rawStatus =
    input.status ?? input.statusId ?? readStr(prev, "status") ?? readStr(prev, "statusId");
  const legacyArchived =
    input.statusId === "archived" ||
    (input.status === undefined && input.statusId === undefined && readStr(prev, "statusId") === "archived");
  let archivedAt = readStr(prev, "archivedAt");
  if (input.archivedAt !== undefined) {
    archivedAt = input.archivedAt;
  } else if (legacyArchived && archivedAt === null) {
    archivedAt = nowIso;
  }
  const status = normalizeLocalVaultProjectStatus(rawStatus);
  const rest = { ...prev };
  delete rest["title"];
  delete rest["statusId"];
  const resolvedKeyPrefix =
    input.keyPrefix !== undefined ? input.keyPrefix : readStr(prev, "keyPrefix");
  return {
    ...rest,
    id: input.id,
    spaceId: input.spaceId,
    name,
    slug: input.slug ?? readStr(prev, "slug") ?? input.id,
    ...(resolvedKeyPrefix !== null ? { keyPrefix: resolvedKeyPrefix } : {}),
    icon: preserveOrOverwrite(input.icon, readStr(prev, "icon")),
    color: preserveOrOverwrite(input.color, readStr(prev, "color") ?? "neutral"),
    status,
    leadId: preserveOrOverwrite(input.leadId, readStr(prev, "leadId")),
    descriptionDocId: preserveOrOverwrite(
      input.descriptionDocId,
      readStr(prev, "descriptionDocId"),
    ),
    guidanceDocId: preserveOrOverwrite(input.guidanceDocId, readStr(prev, "guidanceDocId")),
    startDate: preserveOrOverwrite(input.startDate, readStr(prev, "startDate")),
    targetDate: preserveOrOverwrite(input.targetDate, readStr(prev, "targetDate")),
    summary: input.summary ?? readStrOrEmpty(prev, "summary"),
    properties: preserveOrOverwrite(input.properties, readPlainRecordOrNull(prev["properties"])),
    sortOrder: input.sortOrder !== undefined ? input.sortOrder : readNumOr(prev, "sortOrder", 0),
    orderKey: input.orderKey ?? readStr(prev, "orderKey") ?? "a0",
    tags: input.tags ? [...input.tags] : readTagsFromData(prev),
    archivedAt,
    trashedAt: preserveOrOverwrite(input.trashedAt, readStr(prev, "trashedAt")),
    createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
    updatedAt: nowIso,
  };
}

export function buildLocalVaultCustomObjectData(
  prev: Record<string, unknown>,
  input: LocalVaultCustomObjectInput,
  nowIso: string,
): Record<string, unknown> {
  return {
    ...prev,
    id: input.id,
    typeId: input.entityType,
    spaceId: input.spaceId,
    title: input.title,
    summary: input.summary ?? readStrOrEmpty(prev, "summary"),
    icon: preserveOrOverwrite(input.icon, readStr(prev, "icon")),
    data: input.data,
    tags: input.tags ? [...input.tags] : readTagsFromData(prev),
    coverBlobId: preserveOrOverwrite(input.coverBlobId, readStr(prev, "coverBlobId")),
    trustTier: "owner_authored",
    visibility:
      input.visibility ?? readStr(prev, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User,
    trashedAt: preserveOrOverwrite(input.trashedAt, readStr(prev, "trashedAt")),
    createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
    updatedAt: nowIso,
  };
}

export function buildLocalVaultEntityLinkData(
  prev: Record<string, unknown>,
  input: LocalVaultEntityLinkInput,
  nowIso: string,
): Record<string, unknown> {
  return {
    ...prev,
    id: input.id,
    srcType: input.srcType,
    srcId: input.srcId,
    srcSpaceId: input.srcSpaceId,
    dstType: input.dstType,
    dstId: input.dstId,
    dstSpaceId: input.dstSpaceId ?? null,
    relationKind: input.relationKind,
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.anchor !== undefined ? { anchor: input.anchor } : {}),
    ...(input.reanchorStatus !== undefined ? { reanchorStatus: input.reanchorStatus } : {}),
    createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
    updatedAt: nowIso,
  };
}
