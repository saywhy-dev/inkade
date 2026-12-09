import {
  isDeadLetterOfflineMutation,
  isEvictedOfflineMutation,
  type OfflineMutationBackend,
  type OfflineMutationEnvelopeMeta,
  type OfflineMutationGateway,
  type OfflineMutationPayload,
  type OfflineMutationQueueBackend,
  type OfflineQueuedMutation,
  type PendingOfflineMutation,
} from "./offline-queue-types.ts";

type OfflinePayloadKind = OfflineMutationPayload["kind"];
type MutationOfKind<K extends OfflinePayloadKind> = Extract<
  OfflineQueuedMutation,
  { readonly kind: K }
>;

export interface OfflineMutationHandler<K extends OfflinePayloadKind = OfflinePayloadKind> {
  execute(
    mutation: MutationOfKind<K>,
    client: OfflineMutationGateway,
    backend: OfflineMutationBackend,
  ): Promise<void>;
  formatMarkdown(mutation: MutationOfKind<K>, errorLine: string): string[];
}

export const OFFLINE_MUTATION_HANDLERS: {
  readonly [K in OfflinePayloadKind]: OfflineMutationHandler<K>;
} = {
  create_document: {
    async execute(mutation, client, backend) {
      // `mutation.id` is stable across queue rehydration/replays (`offline_create_<draftKey>`),
      // so a create that reached the server but lost its response is deduped instead of duplicated.
      const created = await client.documents.create(mutation.input, {
        idempotencyKey: mutation.idempotencyKey ?? `offline_${mutation.id}`,
      });
      await backend.putDocument?.(created);
    },
    formatMarkdown(mutation, errorLine) {
      const lines = [
        `# ${mutation.input.title}`,
        "",
        `- Kind: ${mutation.input.kind}`,
        `- Space: ${mutation.input.spaceId}`,
      ];
      if (mutation.input.tags && mutation.input.tags.length > 0) {
        lines.push(`- Tags: ${mutation.input.tags.map((t) => `#${t}`).join(" ")}`);
      }
      if (mutation.input.sourceUrl) lines.push(`- Source: ${mutation.input.sourceUrl}`);
      lines.push(`- Queued: ${mutation.queuedAt}`, `- Error: ${errorLine}`, "");
      if (mutation.input.contentMarkdown) lines.push(mutation.input.contentMarkdown);
      return lines;
    },
  },
  update_document: {
    async execute(mutation, client, backend) {
      const updated = await client.documents.update(mutation.documentId, mutation.input);
      await backend.putDocument?.(updated);
    },
    formatMarkdown(mutation, errorLine) {
      const lines = [
        `# ${mutation.input.title ?? `Update ${mutation.documentId}`}`,
        "",
        `- Document ID: ${mutation.documentId}`,
      ];
      if (mutation.input.tags && mutation.input.tags.length > 0) {
        lines.push(`- Tags: ${mutation.input.tags.map((t) => `#${t}`).join(" ")}`);
      }
      lines.push(`- Queued: ${mutation.queuedAt}`, `- Error: ${errorLine}`);
      if (mutation.lastError?.serverDocument) {
        lines.push(
          `- Server Version: ${mutation.lastError.serverDocument.version} (${mutation.lastError.serverDocument.title})`,
        );
      }
      lines.push("");
      if (mutation.input.contentMarkdown !== undefined) lines.push(mutation.input.contentMarkdown);
      return lines;
    },
  },
  batch_outline: {
    async execute(mutation, client) {
      await client.outlineNodes.batch({
        ...mutation.input,
        documentId: mutation.input.documentId ?? mutation.documentId,
      });
    },
    formatMarkdown(mutation, errorLine) {
      const lines = [
        `# Outline Batch (${mutation.documentId})`,
        "",
        `- Document ID: ${mutation.documentId}`,
        `- Queued: ${mutation.queuedAt}`,
        `- Error: ${errorLine}`,
        "",
      ];
      for (const op of mutation.input.operations) {
        const content =
          "contentMarkdown" in op && typeof op.contentMarkdown === "string"
            ? op.contentMarkdown
            : JSON.stringify(op);
        lines.push(`- [${op.op}] ${content}`);
      }
      return lines;
    },
  },
  daily_append: {
    async execute(mutation, client, backend) {
      const daily = await client.documents.getDaily(mutation.date);
      await client.outlineNodes.create({
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: mutation.input.contentMarkdown,
        checked: mutation.input.checked ?? null,
        authorType: mutation.input.authorType ?? "human",
      });
      await backend.putDocument?.(daily.document);
    },
    formatMarkdown(mutation, errorLine) {
      return [
        `# Daily ${mutation.date}`,
        "",
        `- Queued: ${mutation.queuedAt}`,
        `- Error: ${errorLine}`,
        "",
        mutation.input.contentMarkdown,
      ];
    },
  },
};

export function stripMutationStateFields(
  mutation: OfflineQueuedMutation,
): OfflineMutationPayload & OfflineMutationEnvelopeMeta {
  const { status: _status, nextRetryAt: _nextRetryAt, lastError: _lastError, ...base } = mutation;
  return base;
}

export async function listDeadLetterMutations(
  backend: OfflineMutationQueueBackend,
  options?: { readonly includeEvicted?: boolean | undefined },
): Promise<readonly OfflineQueuedMutation[]> {
  const all = await backend.listMutations();
  return all.filter(
    (m) =>
      isDeadLetterOfflineMutation(m) ||
      (options?.includeEvicted === true && isEvictedOfflineMutation(m)),
  );
}

export async function listEvictedMutations(
  backend: OfflineMutationQueueBackend,
): Promise<readonly OfflineQueuedMutation[]> {
  const all = await backend.listMutations();
  return all.filter(isEvictedOfflineMutation);
}

export async function listActiveMutations(
  backend: OfflineMutationQueueBackend,
): Promise<readonly OfflineQueuedMutation[]> {
  const all = await backend.listMutations();
  return all.filter((m) => !isDeadLetterOfflineMutation(m) && !isEvictedOfflineMutation(m));
}

export async function retryDeadLetterMutation(
  backend: OfflineMutationQueueBackend,
  mutationId: string,
): Promise<PendingOfflineMutation | null> {
  const all = await backend.listMutations();
  const existing = all.find((m) => m.id === mutationId);
  if (!existing) return null;

  const reset: PendingOfflineMutation = {
    ...stripMutationStateFields(existing),
    status: "pending",
    attempts: 0,
    nextRetryAt: null,
  };
  await backend.putMutation(reset);
  return reset;
}

export async function discardDeadLetterMutation(
  backend: OfflineMutationQueueBackend,
  mutationId: string,
): Promise<boolean> {
  const all = await backend.listMutations();
  const existing = all.find((m) => m.id === mutationId);
  if (!existing) return false;
  await backend.deleteMutation(mutationId);
  return true;
}

export function formatDeadLetterAsMarkdown(mutation: OfflineQueuedMutation): string {
  const errParts: string[] = [];
  if (mutation.lastError?.status !== undefined) errParts.push(`HTTP ${mutation.lastError.status}`);
  if (mutation.lastError?.code) errParts.push(mutation.lastError.code);
  if (mutation.lastError?.message) errParts.push(mutation.lastError.message);
  const errorLine = errParts.length > 0 ? errParts.join(" · ") : "none";

  const handler = OFFLINE_MUTATION_HANDLERS[mutation.kind] as OfflineMutationHandler<
    typeof mutation.kind
  >;
  return handler.formatMarkdown(mutation, errorLine).join("\n").trimEnd();
}
