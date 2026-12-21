import type { SavedViewId, SpaceId } from "@inkade/core";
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
