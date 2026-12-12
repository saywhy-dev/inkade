import type {
  AttachmentId,
  AuditBatchId,
  AuditTransport,
  DocumentSummary,
  ImportCommitInput,
  ImportConflictPolicy,
  ImportFormat,
  Space,
} from "@inkade/core";
import type { ExecutionContext } from "../../../application/execution-context.ts";
import type { Principal } from "../../../types.ts";
import type {
  AttachmentDownload,
  ImportServiceDeps,
  ParsedImportBundle,
} from "../types.ts";

/**
 * Everything the commit stages share for one import run. The mutable collections are the run's
 * accumulators: they are filled by the space tree, attachment upload, and document writer stages.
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
  readonly execCtx: ExecutionContext | undefined;
  readonly suppressedCtx: ExecutionContext;
  readonly rootSpace: Space;
  readonly allSpaces: Space[];
  readonly existingDocs: DocumentSummary[];
  readonly attachmentDownloadByKey: Map<string, AttachmentDownload>;
  /** Original export attachment id → newly uploaded attachment id in this workspace. */
  readonly attachmentIdBySourceId: Map<string, AttachmentId>;
  readonly titleByLookupKey: Map<string, string>;
  readonly activeTitleSet: Set<string>;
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
  readonly execCtx: ExecutionContext | undefined;
  readonly suppressedCtx: ExecutionContext;
  readonly rootSpace: Space;
  readonly allSpaces: readonly Space[];
  readonly existingDocs: readonly DocumentSummary[];
}): ImportCommitContext {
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
    suppressedCtx: input.suppressedCtx,
    rootSpace: input.rootSpace,
    allSpaces: [...input.allSpaces],
    existingDocs: [...input.existingDocs],
    attachmentDownloadByKey: new Map(),
    attachmentIdBySourceId: new Map(),
    titleByLookupKey: buildTitleLookup(input.existingDocs),
    activeTitleSet: new Set(input.existingDocs.map((d) => d.title.trim().toLowerCase())),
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
