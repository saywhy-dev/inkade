import { describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asThreadBindingId,
  collectSubtreeIds,
  createOrderKeysBetween,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import fc from "fast-check";
import {
  outlineToProseMirrorDoc,
  prosemirrorToOutlineBatchOps,
} from "./outline-diff-ops.ts";
import { getOutlineItemAttrs, outlineSchema } from "./outline-schema.ts";

const PBT_CONFIG = { seed: 42, numRuns: 100 } as const;

const DOC_ID = asDocumentId("doc_outline_pbt");
const FIXED_ISO = "2026-12-06T00:00:00.000Z";

const contentArb = fc.oneof(
  fc.constant(""),
  fc.constantFrom(
    "Task **bold** & `code`",
    "大纲节点 · 中文内容 🚀",
    "Link [[Spec#Section|Alias]] #tag",
    "snake_case_identifier",
  ),
  fc.string({ minLength: 0, maxLength: 36 }).map((s) => s.replace(/[\r\n]/g, " ")),
);

const noteArb = fc.oneof(
  fc.constant(""),
  fc.constantFrom("附属备注", "Note with **markdown**"),
  fc.string({ minLength: 0, maxLength: 24 }).map((s) => s.replace(/[\r\n]/g, " ")),
);

interface RawNodeSpec {
  readonly parentChoice: number;
  readonly contentMarkdown: string;
  readonly noteMarkdown: string;
  readonly checked: boolean | null;
  readonly collapsed: boolean;
  readonly authorType: "human" | "agent";
  readonly hasBinding: boolean;
}

const rawNodeSpecArb: fc.Arbitrary<RawNodeSpec> = fc.record({
  parentChoice: fc.integer({ min: 0, max: 100 }),
  contentMarkdown: contentArb,
  noteMarkdown: noteArb,
  checked: fc.constantFrom<boolean | null>(null, false, true),
  collapsed: fc.boolean(),
  authorType: fc.constantFrom<"human" | "agent">("human", "agent"),
  hasBinding: fc.boolean(),
});

function buildValidOutlineTree(specs: readonly RawNodeSpec[]): OutlineNode[] {
  const nodes: OutlineNode[] = [];
  const childrenByParent = new Map<OutlineNodeId | null, number[]>();

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!;
    const id = asOutlineNodeId(`nod_pbt_${i}`);
    // Constructively choose either root (null) or a strictly earlier node -> guaranteed acyclic
    const parentNodeId: OutlineNodeId | null =
      i === 0 || spec.parentChoice % 3 === 0
        ? null
        : asOutlineNodeId(`nod_pbt_${spec.parentChoice % i}`);

    const siblings = childrenByParent.get(parentNodeId) ?? [];
    siblings.push(i);
    childrenByParent.set(parentNodeId, siblings);

    nodes.push({
      id,
      documentId: DOC_ID,
      parentNodeId,
      orderKey: "a0",
      contentMarkdown: spec.contentMarkdown,
      contentText: spec.contentMarkdown,
      noteMarkdown: spec.noteMarkdown,
      noteText: spec.noteMarkdown,
      checked: spec.checked,
      collapsed: spec.collapsed,
      authorType: spec.authorType,
      authorId: null,
      sourceBindingId: spec.hasBinding ? asThreadBindingId(`bnd_pbt_${i}`) : null,
      mirrorOfNodeId: null,
      rolledOverToDocId: null,
      createdAt: FIXED_ISO,
      updatedAt: FIXED_ISO,
      deletedAt: null,
      mirrorCount: null,
      embeddedEntity: null,
    });
  }

  // Assign valid strictly-increasing fractional-indexing orderKeys per parent bucket
  for (const indices of childrenByParent.values()) {
    const keys = createOrderKeysBetween(null, null, indices.length);
    for (let k = 0; k < indices.length; k += 1) {
      const nodeIdx = indices[k]!;
      const existing = nodes[nodeIdx]!;
      nodes[nodeIdx] = { ...existing, orderKey: keys[k]! };
    }
  }

  return nodes;
}

const outlineTreeArb = fc
  .array(rawNodeSpecArb, { minLength: 0, maxLength: 16 })
  .map(buildValidOutlineTree);

const nonEmptyOutlineTreeArb = fc
  .array(rawNodeSpecArb, { minLength: 1, maxLength: 16 })
  .map(buildValidOutlineTree);

/**
 * Verifies the forest invariant: every active node's parent chain terminates at `null` without cycles
 * or dangling parent references, and all IDs are unique.
 */
function assertAcyclicForest(nodes: readonly OutlineNode[]): void {
  const active = nodes.filter((n) => n.deletedAt === null);
  const byId = new Map<OutlineNodeId, OutlineNode>();
  for (const node of active) {
    expect(byId.has(node.id)).toBe(false);
    byId.set(node.id, node);
  }
  for (const node of active) {
    const seen = new Set<OutlineNodeId>([node.id]);
    let cur = node.parentNodeId;
    while (cur !== null) {
      expect(byId.has(cur)).toBe(true);
      expect(seen.has(cur)).toBe(false);
      seen.add(cur);
      cur = byId.get(cur)!.parentNodeId;
    }
  }
}

/**
 * Reference batch executor applying `OutlineBatchOperation[]` to an in-memory `OutlineNode[]` store.
 */
function applyOutlineBatchOps(
  prevNodes: readonly OutlineNode[],
  ops: readonly OutlineBatchOperation[],
): {
  readonly nodes: OutlineNode[];
  readonly tempIdMap: ReadonlyMap<string, OutlineNodeId>;
} {
  const byId = new Map<OutlineNodeId, OutlineNode>(
    prevNodes.filter((n) => n.deletedAt === null).map((n) => [n.id, { ...n }]),
  );
  const tempIdMap = new Map<string, OutlineNodeId>();
  let nextServerSeq = 0;

  const resolveRef = (ref: string | null | undefined): OutlineNodeId | null => {
    if (ref === null || ref === undefined) return null;
    const mapped = tempIdMap.get(ref);
    if (mapped) return mapped;
    return asOutlineNodeId(ref);
  };

  for (const op of ops) {
    if (op.op === "create") {
      const serverId = asOutlineNodeId(`nod_srv_${++nextServerSeq}`);
      const parentNodeId = resolveRef(op.parentNodeId);
      if (parentNodeId !== null) {
        expect(byId.has(parentNodeId)).toBe(true);
      }
      const created: OutlineNode = {
        id: serverId,
        documentId: DOC_ID,
        parentNodeId,
        orderKey: op.orderKey ?? "a0",
        contentMarkdown: op.contentMarkdown,
        contentText: op.contentMarkdown,
        noteMarkdown: op.noteMarkdown ?? "",
        noteText: op.noteMarkdown ?? "",
        checked: op.checked ?? null,
        collapsed: op.collapsed ?? false,
        authorType: op.authorType ?? "human",
        authorId: null,
        sourceBindingId: op.sourceBindingId ?? null,
        mirrorOfNodeId: resolveRef(op.mirrorOfNodeId),
        rolledOverToDocId: null,
        createdAt: FIXED_ISO,
        updatedAt: FIXED_ISO,
        deletedAt: null,
        mirrorCount: null,
        embeddedEntity: null,
      };
      byId.set(serverId, created);
      if (op.tempId) {
        tempIdMap.set(op.tempId, serverId);
      }
      continue;
    }

    if (op.op === "move") {
      const targetId = resolveRef(op.nodeId);
      expect(targetId).not.toBeNull();
      const existing = byId.get(targetId!);
      expect(existing).toBeDefined();
      const parentNodeId = resolveRef(op.parentNodeId);
      if (parentNodeId !== null) {
        expect(byId.has(parentNodeId)).toBe(true);
        // Step-wise acyclicity: target parent must never currently be inside targetId's subtree
        let cur: OutlineNodeId | null = parentNodeId;
        while (cur !== null) {
          expect(cur).not.toBe(targetId);
          cur = byId.get(cur)?.parentNodeId ?? null;
        }
      }
      byId.set(targetId!, {
        ...existing!,
        parentNodeId,
        ...(op.orderKey !== undefined ? { orderKey: op.orderKey } : {}),
      });
      continue;
    }

    if (op.op === "update") {
      const targetId = resolveRef(op.nodeId);
      expect(targetId).not.toBeNull();
      const existing = byId.get(targetId!);
      expect(existing).toBeDefined();
      byId.set(targetId!, {
        ...existing!,
        ...(op.contentMarkdown !== undefined
          ? { contentMarkdown: op.contentMarkdown, contentText: op.contentMarkdown }
          : {}),
        ...(op.noteMarkdown !== undefined
          ? { noteMarkdown: op.noteMarkdown, noteText: op.noteMarkdown }
          : {}),
        ...(op.checked !== undefined ? { checked: op.checked } : {}),
        ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
        ...(op.mirrorOfNodeId !== undefined
          ? { mirrorOfNodeId: resolveRef(op.mirrorOfNodeId) }
          : {}),
      });
      continue;
    }

    const targetId = resolveRef(op.nodeId);
    expect(targetId).not.toBeNull();
    const subtree = collectSubtreeIds([...byId.values()], targetId!, {
      includeRoot: true,
      activeOnly: true,
    });
    for (const delId of subtree) {
      byId.delete(delId);
    }
  }

  return { nodes: [...byId.values()], tempIdMap };
}

interface ItemFieldMutation {
  readonly contentMarkdown?: string | undefined;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
}

function buildTextChildren(text: string): PMNode[] {
  return text.length > 0 ? [outlineSchema.text(text)] : [];
}

function transformPMItem(
  item: PMNode,
  editsById: ReadonlyMap<string, ItemFieldMutation>,
): PMNode {
  const itemType = outlineSchema.nodes["outlineItem"];
  const paraType = outlineSchema.nodes["outlineParagraph"];
  const noteType = outlineSchema.nodes["outlineNote"];
  const attrs = getOutlineItemAttrs(item.attrs);
  const edit = attrs.nodeId ? editsById.get(attrs.nodeId) : undefined;

  let paragraphText = "";
  let noteText = "";
  const childItems: PMNode[] = [];
  for (let i = 0; i < item.childCount; i += 1) {
    const child = item.child(i);
    if (child.type.name === "outlineParagraph") {
      paragraphText = child.textContent;
    } else if (child.type.name === "outlineNote") {
      noteText = child.textContent;
    } else if (child.type.name === "outlineItem") {
      childItems.push(transformPMItem(child, editsById));
    }
  }

  const nextContent = edit?.contentMarkdown !== undefined ? edit.contentMarkdown : paragraphText;
  const nextNote = edit?.noteMarkdown !== undefined ? edit.noteMarkdown : noteText;
  const nextChildren: PMNode[] = [paraType.create(null, buildTextChildren(nextContent))];
  if (nextNote.length > 0) {
    nextChildren.push(noteType.create(null, buildTextChildren(nextNote)));
  }
  nextChildren.push(...childItems);

  return itemType.create(
    {
      ...attrs,
      ...(edit?.checked !== undefined ? { checked: edit.checked } : {}),
      ...(edit?.collapsed !== undefined ? { collapsed: edit.collapsed } : {}),
    },
    nextChildren,
  );
}

function resolveDocTempIds(doc: PMNode, tempIdMap: ReadonlyMap<string, OutlineNodeId>): PMNode {
  const itemType = outlineSchema.nodes["outlineItem"];
  const docType = outlineSchema.nodes["outlineDoc"];

  const mapItem = (item: PMNode): PMNode => {
    const attrs = getOutlineItemAttrs(item.attrs);
    const mappedId = attrs.nodeId ? (tempIdMap.get(attrs.nodeId) ?? attrs.nodeId) : null;
    const nextChildren: PMNode[] = [];
    for (let i = 0; i < item.childCount; i += 1) {
      const child = item.child(i);
      nextChildren.push(child.type.name === "outlineItem" ? mapItem(child) : child);
    }
    return itemType.create({ ...attrs, nodeId: mappedId }, nextChildren);
  };

  const roots: PMNode[] = [];
  for (let i = 0; i < doc.childCount; i += 1) {
    roots.push(mapItem(doc.child(i)));
  }
  return docType.create(null, roots);
}

function collectPMItemIds(doc: PMNode): Set<string> {
  const ids = new Set<string>();
  const walk = (node: PMNode): void => {
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      if (child.type.name === "outlineItem") {
        const nid = getOutlineItemAttrs(child.attrs).nodeId;
        if (nid) ids.add(nid);
        walk(child);
      }
    }
  };
  walk(doc);
  return ids;
}

describe("packages/editor outline-diff-ops property-based invariants", () => {
  it("zero-noise invariant: arbitrary valid OutlineNode trees round-trip through ProseMirror with 0 ops (full and zoomed)", () => {
    fc.assert(
      fc.property(outlineTreeArb, fc.integer({ min: 0, max: 100 }), (nodes, zoomPick) => {
        assertAcyclicForest(nodes);

        const doc = outlineToProseMirrorDoc(nodes);
        const ops = prosemirrorToOutlineBatchOps(nodes, doc);
        expect(ops).toEqual([]);

        if (nodes.length > 0) {
          const focusRootId = nodes[zoomPick % nodes.length]!.id;
          const zoomedDoc = outlineToProseMirrorDoc(nodes, focusRootId);
          const zoomedOps = prosemirrorToOutlineBatchOps(nodes, zoomedDoc, focusRootId);
          expect(zoomedOps).toEqual([]);
        }
      }),
      PBT_CONFIG,
    );
  });

  it("field edits (content/note/checked/collapsed) emit only updates, preserve every nodeId, stay acyclic, and converge to 0 ops", () => {
    const fieldMutationArb = fc.record({
      targetPick: fc.integer({ min: 0, max: 100 }),
      mutateContent: fc.boolean(),
      contentMarkdown: contentArb,
      mutateNote: fc.boolean(),
      noteMarkdown: noteArb,
      mutateChecked: fc.boolean(),
      checked: fc.constantFrom<boolean | null>(null, false, true),
      mutateCollapsed: fc.boolean(),
      collapsed: fc.boolean(),
    });

    fc.assert(
      fc.property(
        nonEmptyOutlineTreeArb,
        fc.array(fieldMutationArb, { minLength: 1, maxLength: 10 }),
        (nodes, mutations) => {
          const docType = outlineSchema.nodes["outlineDoc"];
          const initialDoc = outlineToProseMirrorDoc(nodes);

          const editsById = new Map<string, ItemFieldMutation>();
          for (const mut of mutations) {
            const target = nodes[mut.targetPick % nodes.length]!;
            const prev = editsById.get(target.id) ?? {};
            editsById.set(target.id, {
              ...prev,
              ...(mut.mutateContent ? { contentMarkdown: mut.contentMarkdown } : {}),
              ...(mut.mutateNote ? { noteMarkdown: mut.noteMarkdown } : {}),
              ...(mut.mutateChecked ? { checked: mut.checked } : {}),
              ...(mut.mutateCollapsed ? { collapsed: mut.collapsed } : {}),
            });
          }

          const editedRoots: PMNode[] = [];
          for (let i = 0; i < initialDoc.childCount; i += 1) {
            editedRoots.push(transformPMItem(initialDoc.child(i), editsById));
          }
          const editedDoc = docType.create(null, editedRoots);

          const ops = prosemirrorToOutlineBatchOps(nodes, editedDoc);

          // Pure field edits must never drop/recreate/move any nodeId
          expect(ops.every((o) => o.op === "update")).toBe(true);

          const { nodes: applied } = applyOutlineBatchOps(nodes, ops);
          assertAcyclicForest(applied);

          // Exact nodeId preservation
          expect(new Set(applied.map((n) => n.id))).toEqual(new Set(nodes.map((n) => n.id)));

          // Convergence to 0 ops on re-diff
          expect(prosemirrorToOutlineBatchOps(applied, editedDoc)).toEqual([]);
          const rebuiltDoc = outlineToProseMirrorDoc(applied);
          expect(prosemirrorToOutlineBatchOps(applied, rebuiltDoc)).toEqual([]);
          expect(rebuiltDoc.toJSON()).toEqual(editedDoc.toJSON());
        },
      ),
      PBT_CONFIG,
    );
  });

  it("structural mutations (reorder, reparent, insert, delete + field edits) converge to 0 ops, remain acyclic, and never drop surviving nodeIds", () => {
    const structSpecArb = fc.record({
      reverseTopLevel: fc.boolean(),
      indentSecondUnderFirst: fc.boolean(),
      insertNewChild: fc.boolean(),
      newChildContent: contentArb,
      newChildChecked: fc.constantFrom<boolean | null>(null, false, true),
      dropLastRoot: fc.boolean(),
      editContent: contentArb,
      editChecked: fc.constantFrom<boolean | null>(null, false, true),
      editCollapsed: fc.boolean(),
    });

    fc.assert(
      fc.property(nonEmptyOutlineTreeArb, structSpecArb, (nodes, spec) => {
        const itemType = outlineSchema.nodes["outlineItem"];
        const paraType = outlineSchema.nodes["outlineParagraph"];
        const docType = outlineSchema.nodes["outlineDoc"];

        const initialDoc = outlineToProseMirrorDoc(nodes);
        let rootItems: PMNode[] = [];
        for (let i = 0; i < initialDoc.childCount; i += 1) {
          rootItems.push(initialDoc.child(i));
        }

        // 1. Optional field edit on first root
        const firstRootId = getOutlineItemAttrs(rootItems[0]!.attrs).nodeId;
        if (firstRootId) {
          rootItems[0] = transformPMItem(
            rootItems[0]!,
            new Map([
              [
                firstRootId,
                {
                  contentMarkdown: spec.editContent,
                  checked: spec.editChecked,
                  collapsed: spec.editCollapsed,
                },
              ],
            ]),
          );
        }

        // 2. Optional reorder of top-level siblings
        if (spec.reverseTopLevel && rootItems.length >= 2) {
          rootItems = [...rootItems].reverse();
        }

        // 3. Optional reparent (indent second root under first root)
        if (spec.indentSecondUnderFirst && rootItems.length >= 2) {
          const [first, second, ...rest] = rootItems;
          const firstChildren: PMNode[] = [];
          for (let i = 0; i < first!.childCount; i += 1) {
            firstChildren.push(first!.child(i));
          }
          firstChildren.push(second!);
          rootItems = [itemType.create(first!.attrs, firstChildren), ...rest];
        }

        // 4. Optional delete of last root (only when >= 2 roots remain)
        if (spec.dropLastRoot && rootItems.length >= 2) {
          rootItems = rootItems.slice(0, -1);
        }

        // 5. Optional insert of new item with nested child under first root
        if (spec.insertNewChild) {
          const newChild = itemType.create(
            {
              nodeId: "temp_pbt_new_1",
              checked: spec.newChildChecked,
              collapsed: false,
              authorType: "human",
              sourceBindingId: null,
              mirrorOfNodeId: null,
              rolledOverToDocId: null,
            },
            [
              paraType.create(null, buildTextChildren(spec.newChildContent)),
              itemType.create(
                {
                  nodeId: "temp_pbt_new_2",
                  checked: null,
                  collapsed: false,
                  authorType: "human",
                  sourceBindingId: null,
                  mirrorOfNodeId: null,
                  rolledOverToDocId: null,
                },
                [paraType.create(null, buildTextChildren("Nested new child"))],
              ),
            ],
          );
          const first = rootItems[0]!;
          const firstChildren: PMNode[] = [];
          for (let i = 0; i < first.childCount; i += 1) {
            firstChildren.push(first.child(i));
          }
          firstChildren.push(newChild);
          rootItems[0] = itemType.create(first.attrs, firstChildren);
        }

        const mutatedDoc = docType.create(null, rootItems);
        const origIds = new Set<string>(nodes.map((n) => n.id));
        const survivingOrigIds = new Set(
          [...collectPMItemIds(mutatedDoc)].filter((id) => origIds.has(id)),
        );

        const ops = prosemirrorToOutlineBatchOps(nodes, mutatedDoc);

        // Phase ordering contract: creates -> moves -> updates -> deletes
        const phaseRank = (op: OutlineBatchOperation): number =>
          op.op === "create" ? 0 : op.op === "move" ? 1 : op.op === "update" ? 2 : 3;
        for (let i = 1; i < ops.length; i += 1) {
          expect(phaseRank(ops[i - 1]!)).toBeLessThanOrEqual(phaseRank(ops[i]!));
        }

        const { nodes: applied, tempIdMap } = applyOutlineBatchOps(nodes, ops);
        assertAcyclicForest(applied);

        // No surviving persisted nodeId was lost
        const appliedIds = new Set<string>(applied.map((n) => n.id));
        for (const id of survivingOrigIds) {
          expect(appliedIds.has(id)).toBe(true);
        }

        // Exact convergence to 0 ops after resolving newly created tempIds
        const resolvedDoc = resolveDocTempIds(mutatedDoc, tempIdMap);
        expect(prosemirrorToOutlineBatchOps(applied, resolvedDoc)).toEqual([]);

        const rebuiltDoc = outlineToProseMirrorDoc(applied);
        expect(prosemirrorToOutlineBatchOps(applied, rebuiltDoc)).toEqual([]);
        expect(rebuiltDoc.toJSON()).toEqual(resolvedDoc.toJSON());
      }),
      PBT_CONFIG,
    );
  });

  it("arbitrary tree reorganization (cross-subtree reparenting, parent-delete with rescued children, reparent under new tempId, arbitrary LIS shuffle) converges to 0 ops", () => {
    const targetNodeSpecArb = fc.record({
      reuseOriginal: fc.boolean(),
      origPick: fc.integer({ min: 0, max: 100 }),
      parentChoice: fc.integer({ min: 0, max: 100 }),
      contentMarkdown: contentArb,
      noteMarkdown: noteArb,
      checked: fc.constantFrom<boolean | null>(null, false, true),
      collapsed: fc.boolean(),
    });

    fc.assert(
      fc.property(
        nonEmptyOutlineTreeArb,
        fc.array(targetNodeSpecArb, { minLength: 1, maxLength: 16 }),
        (prevNodes, targetSpecs) => {
          const itemType = outlineSchema.nodes["outlineItem"];
          const paraType = outlineSchema.nodes["outlineParagraph"];
          const noteType = outlineSchema.nodes["outlineNote"];
          const docType = outlineSchema.nodes["outlineDoc"];

          // Build an arbitrary valid target PM tree sharing a random subset of prevNodes' IDs + new tempIds
          const usedOrigIds = new Set<string>();
          const targetEntries: Array<{
            readonly id: string;
            readonly parentIdx: number | null;
            readonly contentMarkdown: string;
            readonly noteMarkdown: string;
            readonly checked: boolean | null;
            readonly collapsed: boolean;
          }> = [];

          for (let i = 0; i < targetSpecs.length; i += 1) {
            const spec = targetSpecs[i]!;
            let chosenId = `temp_reorg_${i}`;
            if (spec.reuseOriginal) {
              const candidate = prevNodes[spec.origPick % prevNodes.length]!.id;
              if (!usedOrigIds.has(candidate)) {
                usedOrigIds.add(candidate);
                chosenId = candidate;
              }
            }
            const parentIdx = i === 0 || spec.parentChoice % 3 === 0 ? null : spec.parentChoice % i;
            targetEntries.push({
              id: chosenId,
              parentIdx,
              contentMarkdown: spec.contentMarkdown,
              noteMarkdown: spec.noteMarkdown,
              checked: spec.checked,
              collapsed: spec.collapsed,
            });
          }

          const childIndicesByParent = new Map<number | null, number[]>();
          for (let i = 0; i < targetEntries.length; i += 1) {
            const p = targetEntries[i]!.parentIdx;
            const list = childIndicesByParent.get(p) ?? [];
            list.push(i);
            childIndicesByParent.set(p, list);
          }

          const buildPM = (idx: number): PMNode => {
            const entry = targetEntries[idx]!;
            const children: PMNode[] = [
              paraType.create(null, buildTextChildren(entry.contentMarkdown)),
            ];
            if (entry.noteMarkdown.length > 0) {
              children.push(noteType.create(null, buildTextChildren(entry.noteMarkdown)));
            }
            for (const cIdx of childIndicesByParent.get(idx) ?? []) {
              children.push(buildPM(cIdx));
            }
            const origNode = prevNodes.find((n) => n.id === entry.id);
            return itemType.create(
              {
                nodeId: entry.id,
                checked: entry.checked,
                collapsed: entry.collapsed,
                authorType: origNode?.authorType ?? "human",
                sourceBindingId: origNode?.sourceBindingId ?? null,
                mirrorOfNodeId: origNode?.mirrorOfNodeId ?? null,
                rolledOverToDocId: origNode?.rolledOverToDocId ?? null,
              },
              children,
            );
          };

          const rootPMItems = (childIndicesByParent.get(null) ?? []).map(buildPM);
          const nextDoc = docType.create(null, rootPMItems);

          const ops = prosemirrorToOutlineBatchOps(prevNodes, nextDoc);
          const { nodes: applied, tempIdMap } = applyOutlineBatchOps(prevNodes, ops);
          assertAcyclicForest(applied);

          // Every reused original nodeId survived intact
          const appliedIdSet = new Set<string>(applied.map((n) => n.id));
          for (const id of usedOrigIds) {
            expect(appliedIdSet.has(id)).toBe(true);
          }
          expect(applied.length).toBe(targetEntries.length);

          // Re-diffing after applying ops converges to 0 ops
          const resolvedDoc = resolveDocTempIds(nextDoc, tempIdMap);
          expect(prosemirrorToOutlineBatchOps(applied, resolvedDoc)).toEqual([]);
          expect(outlineToProseMirrorDoc(applied).toJSON()).toEqual(resolvedDoc.toJSON());
        },
      ),
      PBT_CONFIG,
    );
  });
});
