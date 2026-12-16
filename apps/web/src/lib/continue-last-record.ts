import {
  asOutlineNodeId,
  ID_PREFIXES,
  isPrefixedId,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNodeId,
} from "@inkade/core";
import {
  inkadeQueryKeys,
  type InkadeClient,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import {
  resolveContinueLastOutlineIdentity,
  writeContinueLastOutline,
  type ContinueLastOutlineIdentity,
} from "./continue-last-storage.ts";

function resolveInstanceOrigin(baseUrl: string | undefined): string | null {
  const candidate = baseUrl?.trim();
  if (candidate && /^https?:\/\//i.test(candidate)) {
    try {
      return new URL(candidate).origin;
    } catch {
      // intentional-fallback: malformed URL keeps the trimmed configuration string as origin
      return candidate;
    }
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return candidate && candidate.length > 0 ? candidate : null;
}

export function resolveWebContinueLastIdentity(input: {
  readonly client: Pick<InkadeClient, "getConnectionConfig">;
  readonly queryClient: Pick<QueryClient, "getQueryData">;
  readonly whoami?: WhoAmIScopeResponse | null | undefined;
}): ContinueLastOutlineIdentity | null {
  const config = input.client.getConnectionConfig();
  const whoami =
    input.whoami ??
    input.queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami());
  return resolveContinueLastOutlineIdentity({
    origin: resolveInstanceOrigin(config.baseUrl),
    userId: whoami?.userId ?? whoami?.tokenId ?? null,
    workspaceId: whoami?.workspaceId ?? config.workspaceId ?? null,
  });
}

function isCollapseOnlyUpdate(
  operation: Extract<OutlineBatchOperation, { readonly op: "update" }>,
): boolean {
  return (
    operation.collapsed !== undefined &&
    operation.contentMarkdown === undefined &&
    operation.noteMarkdown === undefined &&
    operation.checked === undefined &&
    operation.embeddedEntity === undefined &&
    operation.mirrorOfNodeId === undefined &&
    operation.rolledOverToDocId === undefined
  );
}

/**
 * Picks the last genuinely edited outline node from a locally committed batch. Pure collapse
 * updates and deletions never become a resume target; creates resolve through the server's temp id
 * map so the stored pointer only ever names a persisted node.
 */
export function resolveEditedOutlineNodeId(
  operations: readonly OutlineBatchOperation[],
  tempIdMap?: Readonly<Record<string, string>>,
): OutlineNodeId | null {
  for (let index = operations.length - 1; index >= 0; index -= 1) {
    const operation = operations[index];
    if (!operation || operation.op === "delete") continue;
    if (operation.op === "create") {
      const tempId = operation.tempId;
      const mapped = tempId ? tempIdMap?.[tempId] : undefined;
      if (mapped && isPrefixedId(ID_PREFIXES.outlineNode, mapped)) {
        return asOutlineNodeId(mapped);
      }
      continue;
    }
    if (operation.op === "update" && isCollapseOnlyUpdate(operation)) continue;
    if (isPrefixedId(ID_PREFIXES.outlineNode, operation.nodeId)) {
      return asOutlineNodeId(operation.nodeId);
    }
  }
  return null;
}

export function recordContinueLastOutlineFromBatch(input: {
  readonly client: Pick<InkadeClient, "getConnectionConfig">;
  readonly queryClient: Pick<QueryClient, "getQueryData">;
  readonly whoami?: WhoAmIScopeResponse | null | undefined;
  readonly documentId: DocumentId;
  readonly operations: readonly OutlineBatchOperation[];
  readonly tempIdMap?: Readonly<Record<string, string>> | undefined;
  readonly updatedAt?: string | undefined;
}): void {
  const nodeId = resolveEditedOutlineNodeId(input.operations, input.tempIdMap);
  if (!nodeId) return;
  const identity = resolveWebContinueLastIdentity({
    client: input.client,
    queryClient: input.queryClient,
    whoami: input.whoami,
  });
  if (!identity) return;
  writeContinueLastOutline(identity, {
    docId: input.documentId,
    nodeId,
    updatedAt: input.updatedAt,
  });
}
