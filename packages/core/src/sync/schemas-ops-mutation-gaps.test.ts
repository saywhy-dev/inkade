import { describe, expect, test } from "bun:test";
import { syncMutationOpSchema } from "./schemas-ops.ts";

describe("schemas-ops mutation gaps", () => {
  test("entity_comment:create rejects both authorType and authorName while allowing normal fields", () => {
    const base = {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: "cmt_1",
      targetType: "document",
      targetId: "doc_1",
      input: {
        targetType: "document",
        targetId: "doc_1",
        bodyMarkdown: "Review comment",
      },
    };
    expect(syncMutationOpSchema.safeParse(base).success).toBe(true);

    expect(
      syncMutationOpSchema.safeParse({
        ...base,
        input: { ...base.input, authorType: "human" },
      }).success,
    ).toBe(false);

    expect(
      syncMutationOpSchema.safeParse({
        ...base,
        input: { ...base.input, authorName: "Spoofed" },
      }).success,
    ).toBe(false);
  });

  test("relation.mutate rejects non-string relation or action individually", () => {
    expect(
      syncMutationOpSchema.safeParse({
        op: "relation.mutate",
        relation: "entity_tag",
        action: 123,
      }).success,
    ).toBe(false);

    expect(
      syncMutationOpSchema.safeParse({
        op: "relation.mutate",
        relation: 123,
        action: "attach",
      }).success,
    ).toBe(false);
  });

  test("unsupported op message formats string op directly and JSON-stringifies non-string op", () => {
    const strRes = syncMutationOpSchema.safeParse({ op: "bogus.op" });
    expect(strRes.success).toBe(false);
    if (!strRes.success) {
      expect(strRes.error.issues[0]?.message).toContain('"bogus.op"');
      expect(strRes.error.issues[0]?.message).not.toContain('""bogus.op""');
    }

    const numRes = syncMutationOpSchema.safeParse({ op: 42 });
    expect(numRes.success).toBe(false);
    if (!numRes.success) {
      expect(numRes.error.issues[0]?.message).toContain('"42"');
    }
  });
});
