import { queryOptions, useQuery, type UseQueryResult } from "@tanstack/react-query";
import type {
  AttachmentRecord,
  DocumentArtifact,
  DocumentArtifactId,
  DocumentArtifactSummary,
  DocumentId,
  EntityType,
  SandboxRuntimeConfigStatus,
} from "@inkade/core";
import type { InkadeClient } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeClient } from "../provider.tsx";
import { applyBaseOptions, nullableIdQuery, type BaseQueryOptions } from "./query-helpers.ts";

export const attachmentsArtifactsQueryOptions = {
  attachments: (
    client: InkadeClient,
    filter: {
      readonly entityType?: EntityType | undefined;
      readonly entityId?: string | undefined;
      readonly orphanOnly?: boolean | undefined;
    } = {},
  ) =>
    queryOptions({
      queryKey: inkadeQueryKeys.attachments({
        ...(filter.entityType !== undefined ? { entityType: filter.entityType } : {}),
        ...(filter.entityId !== undefined ? { entityId: filter.entityId } : {}),
        ...(filter.orphanOnly !== undefined ? { orphanOnly: filter.orphanOnly } : {}),
      }),
      queryFn: () => client.attachments.list(filter),
    }),

  artifactRuntimeConfig: (client: InkadeClient) =>
    queryOptions({
      queryKey: inkadeQueryKeys.artifactRuntimeConfig(),
      queryFn: () => client.artifacts.getRuntimeConfig(),
    }),

  artifacts: (client: InkadeClient, documentId: DocumentId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.artifacts(documentId),
      queryFn: () => client.artifacts.list(documentId),
    }),

  artifact: (client: InkadeClient, artifactId: DocumentArtifactId) =>
    queryOptions({
      queryKey: inkadeQueryKeys.artifact(artifactId),
      queryFn: () => client.artifacts.get(artifactId),
    }),
};

export function useInkadeAttachments(
  filter: {
    readonly entityType?: EntityType | undefined;
    readonly entityId?: string | undefined;
    readonly orphanOnly?: boolean | undefined;
  } = {},
  options?: BaseQueryOptions,
): UseQueryResult<readonly AttachmentRecord[]> {
  const client = useInkadeClient();
  return useQuery({
    ...attachmentsArtifactsQueryOptions.attachments(client, filter),
    ...applyBaseOptions(options),
  });
}

export function useInkadeArtifactRuntimeConfig(
  options?: BaseQueryOptions,
): UseQueryResult<SandboxRuntimeConfigStatus> {
  const client = useInkadeClient();
  return useQuery({
    ...attachmentsArtifactsQueryOptions.artifactRuntimeConfig(client),
    ...applyBaseOptions(options),
  });
}

export function useInkadeDocumentArtifacts(
  documentId: DocumentId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<readonly DocumentArtifactSummary[]> {
  const client = useInkadeClient();
  return useQuery<readonly DocumentArtifactSummary[]>(
    nullableIdQuery<readonly DocumentArtifactSummary[], DocumentId>(
      documentId,
      inkadeQueryKeys.artifactsPrefix(),
      "documentId is required",
      (id) => attachmentsArtifactsQueryOptions.artifacts(client, id),
      options,
    ),
  );
}

export function useInkadeDocumentArtifact(
  artifactId: DocumentArtifactId | undefined,
  options?: BaseQueryOptions,
): UseQueryResult<DocumentArtifact> {
  const client = useInkadeClient();
  return useQuery<DocumentArtifact>(
    nullableIdQuery<DocumentArtifact, DocumentArtifactId>(
      artifactId,
      inkadeQueryKeys.artifactPrefix(),
      "artifactId is required",
      (id) => attachmentsArtifactsQueryOptions.artifact(client, id),
      options,
    ),
  );
}
