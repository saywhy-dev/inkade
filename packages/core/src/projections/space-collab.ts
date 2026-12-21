import type { DocumentId } from "../ids-pure.ts";
import type { OpenEntityType } from "../open-objects/types.ts";
import type { AdeThreadBinding, DocumentKind, EntityCommentListItem } from "../types/index.ts";

export interface SpaceCollabGroup {
  readonly entityKey: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly documentId?: DocumentId | undefined;
  readonly title: string;
  readonly documentKind?: DocumentKind | undefined;
  readonly threads: readonly AdeThreadBinding[];
  readonly comments: readonly EntityCommentListItem[];
  readonly latestActivityAt: string;
}
