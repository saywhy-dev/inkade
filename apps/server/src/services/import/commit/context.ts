import type {
  AttachmentId,
  AuditBatchId,
  AuditTransport,
  DocumentId,
  DocumentSummary,
  ImportCommitInput,
  ImportConflictPolicy,
  ImportFormat,
  ImportManifestDiagnostic,
  ProjectId,
  Space,
  SpaceId,
  TaskId,
} from "@inkade/core";
import type { CommandPipeline } from "../../../application/command-pipeline.ts";
import type { ExecutionContext } from "../../../application/execution-context.ts";
import type { PostCommitQueue } from "../../../application/post-commit.ts";
import type { Principal } from "../../../types.ts";
import type { ImportMatchScope } from "../matching.ts";
import type {
  AttachmentDownload,
  ImportServiceDeps,
  ParsedImportBundle,
} from "../types.ts";

/**
 * Everything the commit stages share for one import run. The mutable collections are the run's
 * accumulators: they are filled by the space tree, attachment upload, and document writer stages.
 *
 * Both write passes reach the database only through `commandPipeline`, and every side effect they
 * produce lands on the single `postCommit` queue — so one coalesced `import.committed` poke is
 * published after the link-rebind pass has committed, never between the two passes.
 */
export interface ImportCommitContext {
  readonly deps: ImportServiceDeps;
  readonly principal: Principal;
  readonly input: ImportCommitInput;
  readonly format: ImportFormat;
  readonly transport: AuditTransport;
  readonly batchId: AuditBatchId;
  readonly policy: ImportConflictPolicy;
  readonly titleOverride: string | undefined;
  readonly bundle: ParsedImportBundle;
  /** Command execution context for every import write: `import` ingress + the shared queue. */
  readonly execCtx: ExecutionContext;
  readonly postCommit: PostCommitQueue;
  readonly commandPipeline: CommandPipeline;
  readonly rootSpace: Space;
  readonly allSpaces: Space[];
  readonly existingDocs: DocumentSummary[];
  /** The same principal/space visibility scope used by preview for every dedupe lookup. */
  readonly matchScope: ImportMatchScope;
  readonly attachmentDownloadByKey: Map<string, AttachmentDownload>;
  /** Original export attachment id → newly uploaded attachment id in this workspace. */
  readonly attachmentIdBySourceId: Map<string, AttachmentId>;
  /** Upload-stage, lock-free pre-authorization whitelist for imported `att_*` rows. */
  readonly authorizedAttachmentIds: Set<AttachmentId>;
  readonly titleByLookupKey: Map<string, string>;
  readonly activeTitleSet: Set<string>;
  /** `${spaceId}\0${slugLower}` for every active visible document (seed + created during import). */
  readonly activeSlugBySpace: Set<string>;
  /** Original exported outline node id -> newly materialized node id in this workspace. */
  readonly outlineNodeIdBySourceId: Map<string, string>;
  /** Original exported space id -> reused/remapped space id in this workspace. */
  readonly importedSpaceIdBySourceId: Map<string, SpaceId>;
  /** Original exported document id -> newly created/matched document id in this workspace. */
  readonly importedDocIdBySourceId: Map<string, DocumentId>;
  /** Original exported project id -> newly created project id in this workspace. */
  readonly importedProjectIdBySourceId: Map<string, ProjectId>;
  /** Original exported task id -> newly created task id in this workspace. */
  readonly importedTaskIdBySourceId: Map<string, TaskId>;
  /** Itemized diagnostics accumulated across parse, space tree, attachment binding, and object links. */
  readonly manifestDiagnostics: ImportManifestDiagnostic[];
  readonly warnings: string[];
}

export function createImportCommitContext(input: {
  readonly deps: ImportServiceDeps;
  readonly principal: Principal;
  readonly input: ImportCommitInput;
  readonly batchId: AuditBatchId;
  readonly transport: AuditTransport;
  readonly policy: ImportConflictPolicy;
  readonly titleOverride: string | undefined;
  readonly bundle: ParsedImportBundle;
  readonly execCtx: ExecutionContext;
  readonly postCommit: PostCommitQueue;
  readonly commandPipeline: CommandPipeline;
  readonly rootSpace: Space;
  readonly allSpaces: readonly Space[];
  readonly existingDocs: readonly DocumentSummary[];
}): ImportCommitContext {
  const allSpaces = [...input.allSpaces];
  return {
    deps: input.deps,
    principal: input.principal,
    input: input.input,
    format: input.input.format,
    transport: input.transport,
    batchId: input.batchId,
    policy: input.policy,
    titleOverride: input.titleOverride,
    bundle: input.bundle,
    execCtx: input.execCtx,
    postCommit: input.postCommit,
    commandPipeline: input.commandPipeline,
    rootSpace: input.rootSpace,
    allSpaces,
    existingDocs: [...input.existingDocs],
    matchScope: { principal: input.principal, allSpaces },
    attachmentDownloadByKey: new Map(),
    attachmentIdBySourceId: new Map(),
    authorizedAttachmentIds: new Set(),
    titleByLookupKey: buildTitleLookup(input.existingDocs),
    activeTitleSet: new Set(input.existingDocs.map((d) => d.title.trim().toLowerCase())),
    activeSlugBySpace: new Set(
      input.existingDocs.map((d) => `${d.spaceId}\0${d.slug.trim().toLowerCase()}`),
    ),
    outlineNodeIdBySourceId: new Map(),
    importedSpaceIdBySourceId: new Map(),
    importedDocIdBySourceId: new Map(),
    importedProjectIdBySourceId: new Map(),
    importedTaskIdBySourceId: new Map(),
    manifestDiagnostics: [...(input.bundle.manifestDiagnostics ?? [])],
    warnings: [...input.bundle.warnings],
  };
}

/** Title/slug → title map so `[[WikiLink]]` and Notion relative links can resolve after import. */
function buildTitleLookup(existingDocs: readonly DocumentSummary[]): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const d of existingDocs) {
    lookup.set(d.title.trim().toLowerCase(), d.title);
    lookup.set(d.slug.trim().toLowerCase(), d.title);
  }
  return lookup;
}
