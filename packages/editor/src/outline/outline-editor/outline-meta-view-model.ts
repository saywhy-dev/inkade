import { asOutlineNodeId, HUMAN_AGENT_ACTOR_TYPES } from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  DocumentId,
  HumanAgentActorType,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { OutlineItemAttrs } from "../outline-schema.ts";

export interface OutlineNodeMetaViewModel {
  readonly needsSlot: boolean;
  readonly signature: string;
  readonly authorType: HumanAgentActorType;
  readonly showAgentBadge: boolean;
  readonly inheritedAgentProvenance: boolean;
  readonly mirrorOfNodeId: OutlineNodeId | null;
  readonly mirroredNode: OutlineNode | null;
  readonly mirrorCount: number;
  readonly rolledOverToDocId: DocumentId | null;
  readonly rolloverDate: string | undefined;
  readonly bindings: readonly AdeThreadBinding[];
}

export function resolveOutlineNodeMetaViewModel(
  attrs: Pick<
    OutlineItemAttrs,
    "nodeId" | "authorType" | "sourceBindingId" | "mirrorOfNodeId" | "rolledOverToDocId"
  >,
  activeById: ReadonlyMap<OutlineNodeId, OutlineNode>,
  bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>,
  rolloverDocDatesById?: ReadonlyMap<DocumentId, string>,
): OutlineNodeMetaViewModel {
  const typedId = attrs.nodeId ? asOutlineNodeId(attrs.nodeId) : null;
  const activeNode = typedId ? activeById.get(typedId) : undefined;
  const nodeBindings = typedId ? (bindingsByNode.get(typedId) ?? []) : [];

  const authorType = activeNode?.authorType ?? attrs.authorType;
  const parentNode = activeNode?.parentNodeId ? activeById.get(activeNode.parentNodeId) : undefined;
  const inheritedAgentProvenance =
    authorType === HUMAN_AGENT_ACTOR_TYPES.byKey.Agent &&
    parentNode?.authorType === HUMAN_AGENT_ACTOR_TYPES.byKey.Agent;
  const showAgentBadge =
    authorType === HUMAN_AGENT_ACTOR_TYPES.byKey.Agent && !inheritedAgentProvenance;
  const mirrorOfNodeId = activeNode?.mirrorOfNodeId ?? attrs.mirrorOfNodeId ?? null;
  const mirroredNode = mirrorOfNodeId ? (activeById.get(mirrorOfNodeId) ?? null) : null;
  const mirrorCount = activeNode?.mirrorCount ?? 0;
  const rolledOverToDocId = attrs.rolledOverToDocId ?? activeNode?.rolledOverToDocId ?? null;
  const rolloverDate = rolledOverToDocId ? rolloverDocDatesById?.get(rolledOverToDocId) : undefined;

  const needsSlot = Boolean(
    showAgentBadge ||
      mirrorOfNodeId ||
      rolledOverToDocId ||
      mirrorCount > 0 ||
      nodeBindings.length > 0,
  );

  const signature = `${authorType}|${showAgentBadge ? "1" : "0"}|${attrs.sourceBindingId ?? ""}|${mirrorOfNodeId ?? ""}|${mirroredNode?.contentText ?? ""}|${mirrorCount}|${rolledOverToDocId ?? ""}|${rolloverDate ?? ""}|${nodeBindings.length}`;

  return {
    needsSlot,
    signature,
    authorType,
    showAgentBadge,
    inheritedAgentProvenance,
    mirrorOfNodeId,
    mirroredNode,
    mirrorCount,
    rolledOverToDocId,
    rolloverDate,
    bindings: nodeBindings,
  };
}
