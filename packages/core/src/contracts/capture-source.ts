import { defineLiteralSet } from "../domain-literals.ts";
import type { DocumentId, OutlineNodeId, ProjectId, SpaceId } from "../ids.ts";
import type { DocumentRecord } from "../types/document.ts";
import type { EntityLinkRecord } from "../types/entity-link.ts";
import type { OutlineNode } from "../types/outline.ts";
import { defineEndpointDescriptor } from "./endpoint.ts";

export * from "./capture-source-pure.ts";

type Empty = Record<never, never>;

/**
 * Controlled document handoff endpoint descriptor and wire contracts for X4
 * desktop inbox triage handoff (move to space/project, convert to article, or append to outline).
 */
export const DOCUMENT_HANDOFF_ACTIONS = /*#__PURE__*/ defineLiteralSet([
  "move_to_target",
  "convert_to_article",
  "append_to_outline",
]);
export type DocumentHandoffAction = (typeof DOCUMENT_HANDOFF_ACTIONS.values)[number];

export interface HandoffDocumentInput {
  readonly action: DocumentHandoffAction;
  readonly targetSpaceId?: SpaceId | undefined;
  readonly targetProjectId?: ProjectId | undefined;
  readonly targetOutlineDocumentId?: DocumentId | undefined;
  readonly parentNodeId?: OutlineNodeId | null | undefined;
  readonly title?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly markArchived?: boolean | undefined;
  readonly trashSource?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface HandoffDocumentResponse {
  readonly action: DocumentHandoffAction;
  readonly sourceDocument: DocumentRecord;
  readonly targetDocument: DocumentRecord | null;
  readonly createdNode: OutlineNode | null;
  readonly projectLink: EntityLinkRecord | null;
  readonly sourceLink: EntityLinkRecord | null;
}

export const HANDOFF_DOCUMENT_ENDPOINT = defineEndpointDescriptor<
  "POST",
  "/api/v1/documents/:id/handoff",
  { readonly id: DocumentId },
  Empty,
  HandoffDocumentInput,
  HandoffDocumentResponse,
  readonly [200]
>({
  method: "POST",
  path: "/api/v1/documents/:id/handoff",
  statuses: [200],
});
