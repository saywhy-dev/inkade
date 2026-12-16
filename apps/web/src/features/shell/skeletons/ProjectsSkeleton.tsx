import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { LibraryGridSkeleton } from "./LibrarySkeletons.tsx";

/**
 * Card-wall placeholder for the project list while its query is still in flight.
 * Rendered instead of the empty state so an unanswered request can never read as
 * "this Space has no projects".
 */
export function ProjectsListSkeleton(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      aria-busy="true"
      className="min-h-0 flex-1 overflow-hidden p-4 lg:p-6"
      data-testid="projects-loading"
      role="status"
    >
      <span className="sr-only">{t("common.loading")}</span>
      <LibraryGridSkeleton />
    </div>
  );
}
