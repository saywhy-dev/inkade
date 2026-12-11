import type { AdeThreadBinding, DocumentId, DocumentKind, SavedViewId, SpaceId, WorkspaceHighlightItem } from "@inkade/core";
import type React from "react";
import type { LibraryViewUrlState } from "../library/types.ts";
import type { TasksViewUrlState } from "../tasks/types.ts";

export type SpaceHubTab = "docs" | "tasks" | "collab";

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

export interface SpaceCollabDocumentGroup {
  readonly documentId: DocumentId;
  readonly documentTitle: string;
  readonly documentKind: DocumentKind;
  readonly threads: readonly AdeThreadBinding[];
  readonly highlights: readonly WorkspaceHighlightItem[];
  readonly latestActivityAt: string;
}
