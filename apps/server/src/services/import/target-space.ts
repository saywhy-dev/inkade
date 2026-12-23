import {
  IMPORT_FORMATS,
  type ImportFormat,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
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
  deps: Pick<ImportServiceDeps, "kernel">,
  principal: Principal,
  targetSpaceId: SpaceId | undefined,
  format: ImportFormat,
): Promise<{ readonly space: Space; readonly allSpaces: readonly Space[] }> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const fallbackPreset = format === IMPORT_FORMATS.byKey.Readwise || format === IMPORT_FORMATS.byKey.Html ? "inbox" : "research";
  const resolved = resolveTargetSpaceOrThrow(allSpaces, {
    preferredSpaceId: targetSpaceId,
    preferredPresets: [fallbackPreset, "research"],
    notFoundMessage: "No active target Space found for import",
  });
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: resolved.id },
    allSpaces,
  );
  return { space: resolved, allSpaces };
}
