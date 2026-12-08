import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  extractExcerpt,
  markdownToPlainText,
  updateMarkdownTaskLine,
  type DocumentId,
  type DocumentRecord,
  type TaskTargetId,
  type UpdateTaskInput,
} from "@inkade/core";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { InkadeMutationOptions } from "../mutations/mutation-helpers.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaDocument } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyOptimisticDocToCaches,
  mapUpdateTaskInputToMarkdownPatch,
} from "./sync-hook-helpers.ts";

export interface LocalFirstMarkdownTaskPatchInput {
  readonly documentId: DocumentId;
  readonly selector: {
    readonly blockKey: string;
    readonly title: string;
    readonly lineIndex?: number | undefined;
  };
  readonly patch: UpdateTaskInput;
  readonly taskId?: TaskTargetId | undefined;
}

export interface LocalFirstMarkdownTaskPatchResult {
  readonly document: DocumentRecord | null;
  readonly mutationId: string | null;
}

/**
 * Local-first Markdown task patch hook: updates the target `- [ ]` task line optimistically in
 * `LocalReplicaStore` + `QueryClient` and enqueues `markdown_task.patch`.
 */
export function useLocalFirstMarkdownTaskPatch(
  options?: InkadeMutationOptions<
    LocalFirstMarkdownTaskPatchResult,
    LocalFirstMarkdownTaskPatchInput
  >,
): UseMutationResult<
  LocalFirstMarkdownTaskPatchResult,
  Error,
  LocalFirstMarkdownTaskPatchInput
> {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    ...options,
    mutationFn: async (vars): Promise<LocalFirstMarkdownTaskPatchResult> => {
      const mdPatch = mapUpdateTaskInputToMarkdownPatch(vars.patch);

      if (!syncCtx?.engine) {
        const client = requireInkadeClient(sdkCtx?.client ?? null);
        if (vars.taskId) {
          const res = await client.tasks.update(vars.taskId, vars.patch);
          await Promise.all([
            ...inkadeInvalidations.taskChanged(queryClient),
            ...inkadeInvalidations.documentChanged(queryClient, { documentId: vars.documentId }),
          ]);
          return { document: res.document ?? null, mutationId: null };
        }
        const doc = await client.documents.get(vars.documentId);
        const patched = updateMarkdownTaskLine(doc.contentMarkdown, vars.selector, mdPatch);
        const updated = patched
          ? await client.documents.update(vars.documentId, {
              contentMarkdown: patched.markdown,
              expectedVersion: doc.version,
            })
          : doc;
        queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
        await Promise.all([
          ...inkadeInvalidations.taskChanged(queryClient),
          ...inkadeInvalidations.documentChanged(queryClient, { documentId: vars.documentId }),
        ]);
        return { document: updated, mutationId: null };
      }

      const replicaStore = syncCtx.replicaStore;
      const existingEntity = replicaStore
        ? await replicaStore.getEntity<DocumentRecord>("document", vars.documentId)
        : null;
      const existingDoc =
        (replicaStore ? await readReplicaDocument(replicaStore, vars.documentId) : null) ??
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ??
        null;

      let updatedDoc: DocumentRecord | null = existingDoc;
      if (existingDoc) {
        const patched = updateMarkdownTaskLine(existingDoc.contentMarkdown, vars.selector, mdPatch);
        if (patched) {
          const nowIso = new Date().toISOString();
          updatedDoc = {
            ...existingDoc,
            contentMarkdown: patched.markdown,
            contentText: markdownToPlainText(patched.markdown),
            excerpt: extractExcerpt(patched.markdown),
            updatedAt: nowIso,
          };
          if (replicaStore) {
            await replicaStore.applyEntriesMonotonic([
              buildReplicaEntityRecord("document", vars.documentId, updatedDoc, {
                existing: existingEntity,
                spaceId: updatedDoc.spaceId,
                documentId: updatedDoc.id,
                version: updatedDoc.version,
                updatedAt: nowIso,
              }),
            ]);
          }
          await applyOptimisticDocToCaches(queryClient, updatedDoc, replicaStore);
        }
      }

      const record = await syncCtx.engine.enqueueMutation({
        kind: "markdown_task.patch",
        entityId: vars.documentId,
        selector: vars.selector,
        patch: vars.patch,
      });

      return { document: updatedDoc, mutationId: record.mutationId };
    },
  });
}
