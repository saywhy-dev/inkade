import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeProjects } from "@inkade/client-runtime";
import type React from "react";
import { Suspense } from "react";
import { lazyNamed } from "../../router/lazy-named.ts";
import { ProjectsListSkeleton } from "../shell/skeletons/ProjectsSkeleton.tsx";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import type { SpaceHubViewProps } from "./types.ts";

const LazyProjectsView = lazyNamed(
  () => import("../projects/ProjectsView.tsx"),
  "ProjectsView",
);

export interface SpaceProjectsTabProps {
  readonly spaceId: SpaceHubViewProps["spaceId"];
  readonly isReadOnly: boolean;
  /** The Space-scoped list query shared with the header counter (`spaceProjectListParams`). */
  readonly projectsQuery: ReturnType<typeof useInkadeProjects>;
}

/**
 * Projects tab shell for the Space Hub. Loading, error, non-empty, and empty are strictly
 * exclusive: a pending query shows the card skeleton, a failure shows a retryable card
 * (never "no projects yet"), and the empty state stays owned by `ProjectsView` after a
 * successful response.
 */
export function SpaceProjectsTab({
  spaceId,
  isReadOnly,
  projectsQuery,
}: SpaceProjectsTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasData = projectsQuery.data !== undefined;

  if (projectsQuery.isPending && !hasData) {
    return <ProjectsListSkeleton />;
  }

  if (projectsQuery.isError && !hasData) {
    return (
      <ViewLoadErrorCard
        description={t("projects.loadFailedDesc")}
        primaryAction={{
          label: t("common.retry"),
          onClick: () => void projectsQuery.refetch(),
          testId: "space-hub-projects-retry",
        }}
        testId="space-hub-projects-error"
        title={t("projects.loadFailedTitle")}
      />
    );
  }

  return (
    <Suspense fallback={<ProjectsListSkeleton />}>
      <LazyProjectsView embeddedInSpaceHub readonly={isReadOnly} spaceId={spaceId} />
    </Suspense>
  );
}
