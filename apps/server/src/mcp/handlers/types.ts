import type {
  DocumentRecord,
  InkadeMcpToolName,
  InkadeToolOutputMap,
  InkadeToolStrictArgsMap,
  McpToolset,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";

export interface McpToolExecutionDeps {
  readonly services: InkadeServices;
  readonly kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">;
  readonly activeToolsets: readonly McpToolset[];
}

export type McpToolHandlerMap = {
  readonly [K in InkadeMcpToolName]: (
    principal: Principal,
    args: InkadeToolStrictArgsMap[K],
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<InkadeToolOutputMap[K]>;
};

export function stampAuditSinkDocument(
  ctx: ExecutionContext,
  doc: Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">,
): void {
  if (!ctx.auditSink) return;
  ctx.auditSink.documentId = doc.id;
  ctx.auditSink.spaceId = doc.spaceId;
  ctx.auditSink.documentKind = doc.kind;
  ctx.auditSink.tags = doc.tags;
}
