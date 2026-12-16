import type {
  AdeThreadBinding,
  DocumentId,
  DocumentKind,
  EntityCommentListItem,
  OpenEntityType,
  SavedViewId,
  SpaceId,
} from "@inkade/core";
import type React from "react";
import type { LibraryViewUrlState } from "../library/types.ts";
import type { TasksViewUrlState } from "../tasks/types.ts";

export type SpaceHubTab = "docs" | "tasks" | "projects" | "collab";

export interface SpaceHubViewProps {
  readonly spaceId: SpaceId;
  readonly tab?: SpaceHubTab | undefined;
  readonly activeViewId?: SavedViewId | undefined;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onTabChange?: ((tab: SpaceHubTab) => void) | undefined;
  readonly renderDocsTab?: (() => React.ReactNode) | undefined;
  readonly renderTasksTab?:
    | ((
        urlState: TasksViewUrlState,
        onUrlStateChange: (patch: Partial<TasksViewUrlState>) => void,
      ) => React.ReactNode)
    | undefined;
}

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

export type SpaceCollabDocumentGroup = SpaceCollabGroup;
