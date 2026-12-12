import type { SpaceId } from "@inkade/core";
import type { ListProjectsParams } from "@inkade/sdk";

/**
 * The single project-list filter every project surface derives its query key from.
 *
 * `useInkadeProjects` builds `inkadeQueryKeys.projects({ spaceId, status, includeArchived })`
 * out of exactly these fields, so the Space Hub header counter and the embedded Projects
 * list land on one cache entry instead of firing two independent requests whose responses
 * can arrive (and be judged empty) at different moments.
 */
export function projectListParams(
  spaceId: SpaceId | undefined,
  includeArchived: boolean,
): ListProjectsParams {
  return { ...(spaceId ? { spaceId } : {}), includeArchived };
}

/** Canonical params for the "active projects of one Space" request. */
export function spaceProjectListParams(spaceId: SpaceId): ListProjectsParams {
  return projectListParams(spaceId, false);
}
