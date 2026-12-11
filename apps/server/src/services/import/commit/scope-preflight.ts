import type { Space } from "@inkade/core";
import { assertNonEmptyWritePrincipal, assertScope } from "../../scope-guard.ts";
import type { ImportCommitContext } from "./context.ts";
import { assertCanCreateChildSpace, resolveImportRootSpace } from "./space-tree.ts";

/**
 * Checks caller authorization for every row the commit would create before any mutation begins.
 * The writer still re-checks each row, but the pre-flight pass guarantees a scope denial in a
 * later document cannot leave earlier documents, spaces, or blobs behind.
 */
export function assertImportCommitScope(ctx: ImportCommitContext): void {
  assertNonEmptyWritePrincipal(ctx.principal, "import documents");
  assertScope(
    ctx.principal.scope,
    "write",
    { entityType: "space", spaceId: ctx.rootSpace.id },
    ctx.allSpaces,
  );

  for (const schemaPlan of ctx.bundle.schemas) {
    const { parent, hasMissingSegments } = resolveExistingFolderSpace(
      ctx,
      ctx.rootSpace,
      schemaPlan.folderPath,
    );
    if (hasMissingSegments) assertCanCreateChildSpace(ctx, parent);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: "space", spaceId: parent.id },
      ctx.allSpaces,
    );
  }

  for (const candidate of ctx.bundle.docs) {
    const root = resolveImportRootSpace(ctx, candidate.workspaceRootSlug);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: "space", spaceId: root.id },
      ctx.allSpaces,
    );
    const { parent, hasMissingSegments } = resolveExistingFolderSpace(
      ctx,
      root,
      candidate.folderSegments.join("/"),
    );
    if (hasMissingSegments) assertCanCreateChildSpace(ctx, parent);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: "document", spaceId: parent.id, tags: [...candidate.tags] },
      ctx.allSpaces,
    );
  }
}

/** Finds the deepest existing prefix without creating or mutating any Space. */
function resolveExistingFolderSpace(
  ctx: ImportCommitContext,
  root: Space,
  folderPath: string,
): { readonly parent: Space; readonly hasMissingSegments: boolean } {
  let parent = root;
  for (const rawSegment of folderPath.split("/").filter(Boolean)) {
    const segment = rawSegment.trim() || "Imported";
    const existingChild = ctx.allSpaces.find(
      (space) =>
        space.archivedAt === null &&
        space.parentId === parent.id &&
        space.name.trim().toLowerCase() === segment.toLowerCase(),
    );
    if (!existingChild) return { parent, hasMissingSegments: true };
    parent = existingChild;
  }
  return { parent, hasMissingSegments: false };
}
