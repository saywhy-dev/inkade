import type { ProjectId, ProjectRecord, SpaceId } from "@inkade/core";

export function filterProjectsForSpace(
  projects: readonly ProjectRecord[],
  spaceId: SpaceId | "",
): readonly ProjectRecord[] {
  return spaceId ? projects.filter((project) => project.spaceId === spaceId) : [];
}

export function resolveProjectSelectionAfterSpaceChange(
  projects: readonly ProjectRecord[],
  selectedProjectId: ProjectId | null,
  nextSpaceId: SpaceId,
): ProjectId | null {
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
  return selectedProject && selectedProject.spaceId !== nextSpaceId ? null : selectedProjectId;
}

export function resolveSpaceAfterProjectSelection(
  projects: readonly ProjectRecord[],
  nextProjectId: ProjectId | null,
): SpaceId | null {
  if (!nextProjectId) return null;
  return projects.find((project) => project.id === nextProjectId)?.spaceId ?? null;
}
