import { nanoid } from "nanoid";

/**
 * Zod-free identity primitives: pure branded-ID constants, types and helpers.
 * Kept separate from the boundary Zod schemas so injected/lightweight hosts can
 * consume IDs without evaluating the zod runtime.
 */

export const ID_PREFIXES = {
  workspace: "ws",
  space: "spc",
  document: "doc",
  outlineNode: "nod",
  revision: "rev",
  link: "lnk",
  threadBinding: "bnd",
  apiToken: "tok",
  projectRule: "rul",
  attachment: "att",
  user: "usr",
  event: "evt",
  auditLog: "aud",
  template: "tpl",
  shareLink: "shr",
  savedView: "view",
  approval: "apr",
  steeringNote: "str",
  agentStep: "stp",
  auditBatch: "bat",
  calendarSub: "csub",
  calendarEvent: "cevt",
  contextPack: "pack",
  documentAsset: "ast",
  rssFeed: "rss",
  ingestWebhook: "whk",
  publicSite: "site",
  briefingJob: "brj",
  briefingRun: "brr",
  wakeEvent: "wke",
  bridgeSession: "bgs",
  documentArtifact: "art",
  pdfAnnotation: "ann",
  sandbox: "sbx",
  workspaceInvitation: "winv",
  task: "tsk",
  project: "prj",
  projectMilestone: "mls",
  workflowState: "wst",
  taskReminder: "rem",
  focusSession: "foc",
  taskAssignment: "tas",
  entityTag: "etg",
  entityAttachment: "eat",
  entityComment: "cmt",
  entityPropertySchema: "eps",
  entityChunk: "chk",
  object: "obj",
  blobDerivative: "bdv",
} as const;

export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];

declare const INKADE_ID_BRAND: unique symbol;

export type BrandedId<P extends IdPrefix> = string & {
  readonly [INKADE_ID_BRAND]: P;
};

export type WorkspaceId = BrandedId<typeof ID_PREFIXES.workspace>;
export type SpaceId = BrandedId<typeof ID_PREFIXES.space>;
export type DocumentId = BrandedId<typeof ID_PREFIXES.document>;
export type OutlineNodeId = BrandedId<typeof ID_PREFIXES.outlineNode>;
export type RevisionId = BrandedId<typeof ID_PREFIXES.revision>;
export type LinkId = BrandedId<typeof ID_PREFIXES.link>;
export type ThreadBindingId = BrandedId<typeof ID_PREFIXES.threadBinding>;
export type ApiTokenId = BrandedId<typeof ID_PREFIXES.apiToken>;
export type ProjectRuleId = BrandedId<typeof ID_PREFIXES.projectRule>;
export type AttachmentId = BrandedId<typeof ID_PREFIXES.attachment>;
export type UserId = BrandedId<typeof ID_PREFIXES.user>;
export type EventId = BrandedId<typeof ID_PREFIXES.event>;
export type AuditLogId = BrandedId<typeof ID_PREFIXES.auditLog>;
export type TemplateId = BrandedId<typeof ID_PREFIXES.template>;
export type ShareLinkId = BrandedId<typeof ID_PREFIXES.shareLink>;
export type SavedViewId = BrandedId<typeof ID_PREFIXES.savedView>;
export type ApprovalId = BrandedId<typeof ID_PREFIXES.approval>;
export type SteeringNoteId = BrandedId<typeof ID_PREFIXES.steeringNote>;
export type AgentStepId = BrandedId<typeof ID_PREFIXES.agentStep>;
export type AuditBatchId = BrandedId<typeof ID_PREFIXES.auditBatch>;
export type CalendarSubId = BrandedId<typeof ID_PREFIXES.calendarSub>;
export type CalendarEventId = BrandedId<typeof ID_PREFIXES.calendarEvent>;
export type ContextPackId = BrandedId<typeof ID_PREFIXES.contextPack>;
export type DocumentAssetId = BrandedId<typeof ID_PREFIXES.documentAsset>;
export type RssFeedId = BrandedId<typeof ID_PREFIXES.rssFeed>;
export type IngestWebhookId = BrandedId<typeof ID_PREFIXES.ingestWebhook>;
export type PublicSiteId = BrandedId<typeof ID_PREFIXES.publicSite>;
export type BriefingJobId = BrandedId<typeof ID_PREFIXES.briefingJob>;
export type BriefingRunId = BrandedId<typeof ID_PREFIXES.briefingRun>;
export type WakeEventId = BrandedId<typeof ID_PREFIXES.wakeEvent>;
export type BridgeSessionId = BrandedId<typeof ID_PREFIXES.bridgeSession>;
export type DocumentArtifactId = BrandedId<typeof ID_PREFIXES.documentArtifact>;
export type PdfAnnotationId = BrandedId<typeof ID_PREFIXES.pdfAnnotation>;
export type SandboxId = BrandedId<typeof ID_PREFIXES.sandbox>;
export type WorkspaceInvitationId = BrandedId<typeof ID_PREFIXES.workspaceInvitation>;
export type TaskId = BrandedId<typeof ID_PREFIXES.task>;
export type ProjectId = BrandedId<typeof ID_PREFIXES.project>;
export type ProjectMilestoneId = BrandedId<typeof ID_PREFIXES.projectMilestone>;
export type WorkflowStateId = BrandedId<typeof ID_PREFIXES.workflowState>;
export type TaskReminderId = BrandedId<typeof ID_PREFIXES.taskReminder>;
export type FocusSessionId = BrandedId<typeof ID_PREFIXES.focusSession>;
export type TaskAssignmentId = BrandedId<typeof ID_PREFIXES.taskAssignment>;
export type EntityTagId = BrandedId<typeof ID_PREFIXES.entityTag>;
export type EntityAttachmentId = BrandedId<typeof ID_PREFIXES.entityAttachment>;
export type EntityCommentId = BrandedId<typeof ID_PREFIXES.entityComment>;
export type EntityPropertySchemaId = BrandedId<typeof ID_PREFIXES.entityPropertySchema>;
export type EntityChunkId = BrandedId<typeof ID_PREFIXES.entityChunk>;
export type ObjectId = BrandedId<typeof ID_PREFIXES.object>;
export type BlobDerivativeId = BrandedId<typeof ID_PREFIXES.blobDerivative>;

export const SYSTEM_SPACE_ID = "_system" as const;
export const SYSTEM_SPACE_ID_PREFIX = "spc__system" as const;
export const PENDING_THREAD_PREFIX = "thr_pending_" as const;
export const ANY_HOST_KIND = "any" as const;
export const DEFAULT_SPACE_SLUGS = {
  daily: "daily",
  inbox: "inbox",
  research: "research",
} as const;

export function isSystemSpaceId(spaceId: string | null | undefined): boolean {
  return (
    typeof spaceId === "string" &&
    (spaceId === SYSTEM_SPACE_ID || spaceId.startsWith(SYSTEM_SPACE_ID_PREFIX))
  );
}

export function isPendingExternalThreadId(externalThreadId: string | null | undefined): boolean {
  return (
    typeof externalThreadId === "string" &&
    externalThreadId.startsWith(PENDING_THREAD_PREFIX)
  );
}

export function createId<P extends IdPrefix>(prefix: P): BrandedId<P> {
  return `${prefix}_${nanoid(12)}` as BrandedId<P>;
}

export const SAFE_ID_SUFFIX_PATTERN = /^[A-Za-z0-9_-]+$/;
export const SAFE_UNPREFIXED_ID_PATTERN = /^[^\r\n\0/\\]+$/;
export const DEFAULT_ID_MAX_LENGTH = 128;

export function isBrandedId<P extends IdPrefix>(
  prefix: P,
  value: unknown,
  maxLength: number = DEFAULT_ID_MAX_LENGTH,
): value is BrandedId<P> {
  if (typeof value !== "string") return false;
  if (value.length <= prefix.length + 1 || value.length > maxLength) return false;
  if (!value.startsWith(`${prefix}_`)) return false;
  return SAFE_ID_SUFFIX_PATTERN.test(value.slice(prefix.length + 1));
}

export function isPrefixedId<P extends IdPrefix>(prefix: P, value: unknown): value is BrandedId<P> {
  return isBrandedId(prefix, value, DEFAULT_ID_MAX_LENGTH);
}

export function isDocumentArtifactId(value: unknown): value is DocumentArtifactId {
  return isBrandedId(ID_PREFIXES.documentArtifact, value);
}

/**
 * Marks a trusted non-empty identifier string (DB row, seed constant, URL param, or external user ID)
 * as the corresponding nominal Inkade Branded ID.
 */
export function asId<P extends IdPrefix>(prefix: P, value: string): BrandedId<P> {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid ${prefix} id: expected a non-empty string`);
  }
  return trimmed as BrandedId<P>;
}

/**
 * Strictly validates that `value` carries the canonical `${prefix}_...` prefix and returns the Branded ID.
 */
export function parseId<P extends IdPrefix>(prefix: P, value: string): BrandedId<P> {
  const trimmed = value.trim();
  if (!isPrefixedId(prefix, trimmed)) {
    throw new Error(`Invalid ${prefix} id "${value}": expected prefix "${prefix}_"`);
  }
  return trimmed;
}

function makeAsId<P extends IdPrefix>(prefix: P): (value: string) => BrandedId<P> {
  return (value: string) => asId(prefix, value);
}

export const asWorkspaceId = makeAsId(ID_PREFIXES.workspace);
export const asSpaceId = makeAsId(ID_PREFIXES.space);
export const asDocumentId = makeAsId(ID_PREFIXES.document);
export const asOutlineNodeId = makeAsId(ID_PREFIXES.outlineNode);
export const asRevisionId = makeAsId(ID_PREFIXES.revision);
export const asLinkId = makeAsId(ID_PREFIXES.link);
export const asThreadBindingId = makeAsId(ID_PREFIXES.threadBinding);
export const asApiTokenId = makeAsId(ID_PREFIXES.apiToken);
export const asProjectRuleId = makeAsId(ID_PREFIXES.projectRule);
export const asAttachmentId = makeAsId(ID_PREFIXES.attachment);
export const asUserId = makeAsId(ID_PREFIXES.user);

/** Neutral local-only owner principal used before Better Auth setup. */
export const DEFAULT_LOCAL_OWNER_ID = asUserId("usr_local_owner");
export const asEventId = makeAsId(ID_PREFIXES.event);
export const asAuditLogId = makeAsId(ID_PREFIXES.auditLog);
export const asTemplateId = makeAsId(ID_PREFIXES.template);
export const asShareLinkId = makeAsId(ID_PREFIXES.shareLink);
export const asSavedViewId = makeAsId(ID_PREFIXES.savedView);
export const asApprovalId = makeAsId(ID_PREFIXES.approval);
export const asSteeringNoteId = makeAsId(ID_PREFIXES.steeringNote);
export const asAgentStepId = makeAsId(ID_PREFIXES.agentStep);
export const asAuditBatchId = makeAsId(ID_PREFIXES.auditBatch);
export const asCalendarSubId = makeAsId(ID_PREFIXES.calendarSub);
export const asCalendarEventId = makeAsId(ID_PREFIXES.calendarEvent);
export const asContextPackId = makeAsId(ID_PREFIXES.contextPack);
export const asDocumentAssetId = makeAsId(ID_PREFIXES.documentAsset);
export const asRssFeedId = makeAsId(ID_PREFIXES.rssFeed);
export const asIngestWebhookId = makeAsId(ID_PREFIXES.ingestWebhook);
export const asPublicSiteId = makeAsId(ID_PREFIXES.publicSite);
export const asBriefingJobId = makeAsId(ID_PREFIXES.briefingJob);
export const asBriefingRunId = makeAsId(ID_PREFIXES.briefingRun);
export const asWakeEventId = makeAsId(ID_PREFIXES.wakeEvent);
export const asBridgeSessionId = makeAsId(ID_PREFIXES.bridgeSession);
export const asDocumentArtifactId = makeAsId(ID_PREFIXES.documentArtifact);
export const asPdfAnnotationId = makeAsId(ID_PREFIXES.pdfAnnotation);
export const asSandboxId = makeAsId(ID_PREFIXES.sandbox);
export const asWorkspaceInvitationId = makeAsId(ID_PREFIXES.workspaceInvitation);
export const asTaskId = makeAsId(ID_PREFIXES.task);
export const asProjectId = makeAsId(ID_PREFIXES.project);
export const asProjectMilestoneId = makeAsId(ID_PREFIXES.projectMilestone);
export const asWorkflowStateId = makeAsId(ID_PREFIXES.workflowState);
export const asTaskReminderId = makeAsId(ID_PREFIXES.taskReminder);
export const asFocusSessionId = makeAsId(ID_PREFIXES.focusSession);
export const asTaskAssignmentId = makeAsId(ID_PREFIXES.taskAssignment);
export const asEntityTagId = makeAsId(ID_PREFIXES.entityTag);
export const asEntityAttachmentId = makeAsId(ID_PREFIXES.entityAttachment);
export const asEntityCommentId = makeAsId(ID_PREFIXES.entityComment);
export const asEntityPropertySchemaId = makeAsId(ID_PREFIXES.entityPropertySchema);
export const asEntityChunkId = makeAsId(ID_PREFIXES.entityChunk);
export const asObjectId = makeAsId(ID_PREFIXES.object);
export const asBlobDerivativeId = makeAsId(ID_PREFIXES.blobDerivative);
export function createObjectId(): ObjectId {
  return createId(ID_PREFIXES.object);
}
export function createBlobDerivativeId(): BlobDerivativeId {
  return createId(ID_PREFIXES.blobDerivative);
}

/**
 * Classifies an actor identifier coming from human users (which may originate from external auth
 * providers) or agent API tokens.
 */
export function asActorId(value: string): UserId | ApiTokenId {
  return isPrefixedId(ID_PREFIXES.apiToken, value) ? value : asUserId(value);
}

const DAILY_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Validates that `value` is a real YYYY-MM-DD calendar date.
 */
export function isValidDailyDate(value: string): boolean {
  const match = DAILY_DATE_PATTERN.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}
