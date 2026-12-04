import {
  InkadeError,
  type ImportFormat,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import type { ImportServiceDeps } from "./types.ts";

/**
 * Resolves the import root Space: the requested one, else the format's default slug
 * (`inbox` for clippings, `research` for knowledge imports), then any active Space. Also
 * re-checks write scope on the resolved Space.
 */
export async function resolveTargetSpace(
  deps: Pick<ImportServiceDeps, "spaceRepo">,
  principal: Principal,
  targetSpaceId: SpaceId | undefined,
  format: ImportFormat,
): Promise<{ readonly space: Space; readonly allSpaces: readonly Space[] }> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  const active = allSpaces.filter((s) => s.archivedAt === null);
  const fallbackSlug = format === "readwise" || format === "html" ? "inbox" : "research";
  const resolved =
    (targetSpaceId ? active.find((s) => s.id === targetSpaceId) : undefined) ??
    active.find((s) => s.slug === fallbackSlug) ??
    active.find((s) => s.id === DEFAULT_SPACE_IDS.research) ??
    active[0];
  if (!resolved) {
    throw new InkadeError("NOT_FOUND", "No active target Space found for import");
  }
  assertScope(
    principal.scope,
    "write",
    { spaceId: resolved.id, resourceType: "space" },
    allSpaces,
  );
  return { space: resolved, allSpaces };
}
