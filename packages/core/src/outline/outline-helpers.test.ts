import { describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "../ids.ts";
import type { OutlineNode } from "../types/index.ts";
import {
  buildOutlineChildrenMap,
  compareOrderKeys,
  cycleTodoState,
  extractSlashTrigger,
  extractWikilinkTrigger,
  getOutlineBreadcrumbs,
  isImeComposing,
  toggleTodoCheckedState,
} from "./outline-helpers.ts";

function makeNode(
  overrides: Omit<Partial<OutlineNode>, "id" | "parentNodeId"> & {
    readonly id: string;
    readonly parentNodeId?: string | null | undefined;
  },
): OutlineNode {
  const { id, parentNodeId, ...rest } = overrides;
  return {
    documentId: asDocumentId("doc_1"),
    orderKey: "a0",
    contentMarkdown: id,
    contentText: id,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    noteMarkdown: "",
    mirrorCount: null,
    noteText: "",
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    deletedAt: null,
    ...rest,
    id: asOutlineNodeId(id),
    parentNodeId: parentNodeId ? asOutlineNodeId(parentNodeId) : null,
  };
}

const sampleNodes: OutlineNode[] = [
  makeNode({ id: "n1", orderKey: "a0", contentText: "Project Alpha", contentMarkdown: "Project Alpha" }),
  makeNode({
    id: "n1_1",
    parentNodeId: "n1",
    orderKey: "a0",
    contentText: "Concurrency lock",
    contentMarkdown: "Concurrency lock",
  }),
  makeNode({
    id: "n1_2",
    parentNodeId: "n1",
    orderKey: "a1",
    contentText: "Write tests",
    contentMarkdown: "Write tests",
    checked: false,
  }),
  makeNode({
    id: "n2",
    orderKey: "a1",
    collapsed: true,
    contentText: "Collapsed Root",
    contentMarkdown: "Collapsed Root",
  }),
  makeNode({
    id: "n_deleted",
    orderKey: "a2",
    deletedAt: "2026-11-24T01:00:00.000Z",
  }),
];

describe("packages/core outline-helpers", () => {
  it("compares orderKeys with strict ASCII code-unit ordering", () => {
    expect(compareOrderKeys("a0", "a1")).toBe(-1);
    expect(compareOrderKeys("a1", "a0")).toBe(1);
    expect(compareOrderKeys("a0", "a0")).toBe(0);
    expect(compareOrderKeys("Z9", "a0")).toBe(-1);
  });

  it("groups active nodes by parent sorted by orderKey and excludes deleted nodes", () => {
    const childrenMap = buildOutlineChildrenMap(sampleNodes);
    expect((childrenMap.get(null) ?? []).map((n) => n.id)).toEqual([
      asOutlineNodeId("n1"),
      asOutlineNodeId("n2"),
    ]);
    expect((childrenMap.get(asOutlineNodeId("n1")) ?? []).map((n) => n.id)).toEqual([
      asOutlineNodeId("n1_1"),
      asOutlineNodeId("n1_2"),
    ]);
  });

  it("computes hierarchical breadcrumbs with explicit root and untitled fallbacks", () => {
    const crumbs = getOutlineBreadcrumbs(sampleNodes, asOutlineNodeId("n1_1"), "2026-11-24");
    expect(crumbs).toEqual([
      { id: "__root__", label: "2026-11-24" },
      { id: asOutlineNodeId("n1"), label: "Project Alpha" },
      { id: asOutlineNodeId("n1_1"), label: "Concurrency lock" },
    ]);

    const untitledNode = makeNode({ id: "n_empty", contentText: "", contentMarkdown: "" });
    expect(
      getOutlineBreadcrumbs([untitledNode], asOutlineNodeId("n_empty"), "Root", "No Title"),
    ).toEqual([
      { id: "__root__", label: "Root" },
      { id: asOutlineNodeId("n_empty"), label: "No Title" },
    ]);
  });

  it("detects IME composition across synthetic and native keyboard flags", () => {
    expect(isImeComposing({ key: "Enter", isComposing: true })).toBe(true);
    expect(isImeComposing({ key: "Enter", keyCode: 229 })).toBe(true);
    expect(
      isImeComposing({
        key: "Backspace",
        nativeEvent: { isComposing: true },
      }),
    ).toBe(true);
    expect(isImeComposing({ key: "Enter", isComposing: false })).toBe(false);
  });

  it("cycles todo state across null -> false -> true -> null and toggles checked state", () => {
    expect(cycleTodoState(null)).toBe(false);
    expect(cycleTodoState(false)).toBe(true);
    expect(cycleTodoState(true)).toBe(null);

    expect(toggleTodoCheckedState(false)).toBe(true);
    expect(toggleTodoCheckedState(true)).toBe(false);
    expect(toggleTodoCheckedState(null)).toBeNull();
  });

  it("extracts [[wikilink]] and /slash triggers at cursor position", () => {
    expect(extractWikilinkTrigger("Check [[proj", 12)).toEqual({
      query: "proj",
      startIndex: 6,
    });
    expect(extractWikilinkTrigger("Done [[proj]] next", 18)).toBeNull();

    expect(extractSlashTrigger("/disp", 5)).toEqual({
      query: "disp",
      startIndex: 0,
    });
    expect(extractSlashTrigger("Task /to", 8)).toEqual({
      query: "to",
      startIndex: 5,
    });
    expect(extractSlashTrigger("https://example.com/path", 24)).toBeNull();
  });
});
