import {
  AUDIT_PRINCIPAL_KINDS,
  DEFAULT_HOST_KIND,
  type AdeKind,
  type AdeThreadBinding,
  type DocumentId,
  type EntityRef,
  type ThreadBindingId,
  type WakeEnvelope,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type {
  BridgeRequestContext,
  ExecutionContext,
} from "../../application/execution-context.ts";
import { applyUnownedWakeTransferNotice } from "../../lib/wake-prompt.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { publishWakeEnqueuedEvent } from "./enqueue.ts";
import { loadEntityTargetRecord, type LoadedEntityTarget } from "../entity-target-auth.ts";
import type { WakeServiceKernel } from "./types.ts";

interface ClaimUnownedTarget {
  readonly target: EntityRef;
  readonly bindingId: ThreadBindingId | null;
  readonly adeKind: AdeKind;
  readonly externalThreadId: string;
  readonly workspacePath: string | null;
}

async function claimUnownedWakeEventsCore(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly claim: ClaimUnownedTarget;
  readonly deferPublish?: boolean | undefined;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const { kernel, sseHub, notifyWaiters, principal, claim, deferPublish, ctx } = params;

  const { loaded, transferred } = await kernel.tx.runInTx(async () => {
    const hasUnowned = await kernel.object.hasPendingUnownedWakeEvents(
      principal.workspaceId,
      claim.target,
    );
    if (!hasUnowned) {
      return {
        loaded: null as LoadedEntityTarget | null,
        transferred: [] as readonly WakeEnvelope[],
      };
    }

    const targetRecord = await loadEntityTargetRecord(
      kernel,
      principal.workspaceId,
      claim.target,
    );
    if (!targetRecord || targetRecord.trashed) {
      return {
        loaded: null as LoadedEntityTarget | null,
        transferred: [] as readonly WakeEnvelope[],
      };
    }

    const now = new Date();
    const claimed = await kernel.object.claimUnownedWakeEvents(principal.workspaceId, {
      target: claim.target,
      bindingId: claim.bindingId,
      adeKind: claim.adeKind,
      externalThreadId: claim.externalThreadId,
      workspacePath: claim.workspacePath,
      fallbackBindingTitle: targetRecord.title,
      buildTransferPrompt: (wake) =>
        applyUnownedWakeTransferNotice(wake.formattedPromptText, wake.reason, wake.createdAt, now),
    });

    return { loaded: targetRecord, transferred: claimed };
  });

  if (!deferPublish && loaded && transferred.length > 0) {
    for (const wake of transferred) {
      publishWakeEnqueuedEvent(sseHub, notifyWaiters, loaded, principal, wake, ctx);
    }
  }
  return transferred;
}

export async function claimUnownedForBindingOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly binding: AdeThreadBinding;
  readonly options?: { readonly deferPublish?: boolean | undefined } | undefined;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<readonly WakeEnvelope[]> {
  return claimUnownedWakeEventsCore({
    kernel: params.kernel,
    sseHub: params.sseHub,
    notifyWaiters: params.notifyWaiters,
    principal: params.principal,
    claim: {
      target: params.binding.target,
      bindingId: params.binding.id,
      adeKind: params.binding.adeKind,
      externalThreadId: params.binding.externalThreadId,
      workspacePath: params.binding.externalWorkspaceId,
    },
    deferPublish: params.options?.deferPublish,
    ...(params.ctx !== undefined ? { ctx: params.ctx } : {}),
  });
}

export async function claimUnownedForTargetOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly target: EntityRef;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const { principal, bridgeContext } = params;
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.Token && !bridgeContext?.sessionId) {
    return [];
  }

  return claimUnownedWakeEventsCore({
    kernel: params.kernel,
    sseHub: params.sseHub,
    notifyWaiters: params.notifyWaiters,
    principal,
    claim: {
      target: params.target,
      bindingId: null,
      adeKind: bridgeContext?.host ?? DEFAULT_HOST_KIND,
      externalThreadId:
        bridgeContext?.sessionId ??
        (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? `token:${principal.tokenId}` : `user:${principal.userId}`),
      workspacePath: bridgeContext?.workspacePath ?? null,
    },
    ...(params.ctx !== undefined ? { ctx: params.ctx } : {}),
  });
}

export function claimUnownedForDocumentWriteOp(params: {
  readonly kernel: WakeServiceKernel;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly documentId: DocumentId;
  readonly bridgeContext?: BridgeRequestContext | undefined;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<readonly WakeEnvelope[]> {
  return claimUnownedForTargetOp({
    kernel: params.kernel,
    sseHub: params.sseHub,
    notifyWaiters: params.notifyWaiters,
    principal: params.principal,
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: params.documentId },
    bridgeContext: params.bridgeContext,
    ...(params.ctx !== undefined ? { ctx: params.ctx } : {}),
  });
}
