import {
  type ImportFormat,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { resolveTargetSpaceOrThrow } from "../../lib/default-space-resolver.ts";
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
  const fallbackPreset = format === "readwise" || format === "html" ? "inbox" : "research";
  const resolved = resolveTargetSpaceOrThrow(allSpaces, {
    preferredSpaceId: targetSpaceId,
    preferredPresets: [fallbackPreset, "research"],
    notFoundMessage: "No active target Space found for import",
  });
  assertScope(
    principal.scope,
    "write",
    { spaceId: resolved.id, resourceType: "space" },
    allSpaces,
  );
  return { space: resolved, allSpaces };
}
