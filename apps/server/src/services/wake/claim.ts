import {
  asDocumentId,
  DEFAULT_HOST_KIND,
  type AdeKind,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentRecord,
  type ThreadBindingId,
  type WakeEnvelope,
  type WorkspaceId,
} from "@inkade/core";
import type { BridgeRequestContext } from "../../application/execution-context.ts";
import { applyUnownedWakeTransferNotice } from "../../lib/wake-prompt.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import { publishWakeEnqueuedEvent } from "./enqueue.ts";
import type { WakeServiceRepos } from "./types.ts";

interface ClaimUnownedTarget {
  readonly documentId: DocumentId;
  readonly bindingId: ThreadBindingId | null;
  readonly adeKind: AdeKind;
  readonly externalThreadId: string;
  readonly workspacePath: string | null;
}

async function claimUnownedWakeEventsCore(params: {
  readonly repos: WakeServiceRepos;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly target: ClaimUnownedTarget;
  readonly deferPublish?: boolean | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const { repos, sseHub, notifyWaiters, principal, target, deferPublish } = params;

  const { doc, transferred } = await repos.tx.runInTx(async () => {
    const hasUnowned = await repos.wakeRepo.hasPendingUnownedWakeEvents(
      principal.workspaceId,
      target.documentId,
    );
    if (!hasUnowned) {
      return { doc: null as DocumentRecord | null, transferred: [] as readonly WakeEnvelope[] };
    }

    const doc = await repos.documentRepo.getDocumentById(
      principal.workspaceId,
      target.documentId,
    );
    if (!doc || doc.trashedAt !== null) {
      return { doc: null as DocumentRecord | null, transferred: [] as readonly WakeEnvelope[] };
    }

    const now = new Date();
    const claimed = await repos.wakeRepo.claimUnownedWakeEvents(principal.workspaceId, {
      documentId: asDocumentId(doc.id),
      bindingId: target.bindingId,
      adeKind: target.adeKind,
      externalThreadId: target.externalThreadId,
      workspacePath: target.workspacePath,
      fallbackBindingTitle: doc.title,
      buildTransferPrompt: (wake) =>
        applyUnownedWakeTransferNotice(wake.formattedPromptText, wake.reason, wake.createdAt, now),
    });

    return { doc, transferred: claimed };
  });

  if (!deferPublish && doc && transferred.length > 0) {
    for (const wake of transferred) {
      publishWakeEnqueuedEvent(sseHub, notifyWaiters, doc, principal, wake);
    }
  }
  return transferred;
}

export async function claimUnownedForBindingOp(params: {
  readonly repos: WakeServiceRepos;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly binding: AdeThreadBinding;
  readonly options?: { readonly deferPublish?: boolean | undefined } | undefined;
}): Promise<readonly WakeEnvelope[]> {
  return claimUnownedWakeEventsCore({
    repos: params.repos,
    sseHub: params.sseHub,
    notifyWaiters: params.notifyWaiters,
    principal: params.principal,
    target: {
      documentId: params.binding.documentId,
      bindingId: params.binding.id,
      adeKind: params.binding.adeKind,
      externalThreadId: params.binding.externalThreadId,
      workspacePath: params.binding.externalWorkspaceId,
    },
    deferPublish: params.options?.deferPublish,
  });
}

export async function claimUnownedForDocumentWriteOp(params: {
  readonly repos: WakeServiceRepos;
  readonly sseHub: SseHub;
  readonly notifyWaiters: (workspaceId: WorkspaceId) => void;
  readonly principal: Principal;
  readonly documentId: DocumentId;
  readonly bridgeContext?: BridgeRequestContext | undefined;
}): Promise<readonly WakeEnvelope[]> {
  const { principal, bridgeContext } = params;
  if (principal.kind !== "token" && !bridgeContext?.sessionId) {
    return [];
  }

  return claimUnownedWakeEventsCore({
    repos: params.repos,
    sseHub: params.sseHub,
    notifyWaiters: params.notifyWaiters,
    principal,
    target: {
      documentId: params.documentId,
      bindingId: null,
      adeKind: bridgeContext?.host ?? DEFAULT_HOST_KIND,
      externalThreadId:
        bridgeContext?.sessionId ??
        (principal.kind === "token" ? `token:${principal.tokenId}` : `user:${principal.userId}`),
      workspacePath: bridgeContext?.workspacePath ?? null,
    },
  });
}
