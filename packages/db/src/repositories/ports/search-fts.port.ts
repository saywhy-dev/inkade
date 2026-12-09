import type {
  DocumentKind,
  SearchHit,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";

export interface SearchFtsOptions {
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly tag?: string | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface UpsertFtsEntryInput {
  readonly entityKey: string;
  readonly workspaceId: string;
  readonly entityType: "document" | "outline_node";
  readonly documentId: string;
  readonly nodeId: string | null;
  readonly spaceId: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string;
}

export interface SearchFtsRepo {
  searchFts(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<readonly SearchHit[]>;
  upsertFtsEntry(entry: UpsertFtsEntryInput): Promise<void>;
  deleteFtsByEntityKeyPrefix(prefix: string): Promise<void>;
}
