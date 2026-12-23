import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  assertNever,
  defineLiteralSet,
  defineLiteralSubset,
  type ConstantKey,
  type LiteralSet,
} from "./domain-literals.ts";

type AssertEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const _assertKeyObjectUpsert: AssertEqual<ConstantKey<"object.upsert">, "ObjectUpsert"> = true;
const _assertKeyZhCn: AssertEqual<ConstantKey<"zh-CN">, "ZhCn"> = true;
const _assertKeyP1: AssertEqual<ConstantKey<"p1">, "P1"> = true;
const _assertKeyHardDelete: AssertEqual<ConstantKey<"hard_delete">, "HardDelete"> = true;
const _assertKeyOwnerAuthored: AssertEqual<ConstantKey<"owner_authored">, "OwnerAuthored"> = true;
const _assertKeySavedView: AssertEqual<ConstantKey<"savedView">, "SavedView"> = true;
const _assertKeyWorkItem: AssertEqual<ConstantKey<"WorkItem">, "WorkItem"> = true;
const _assertKeyDigitPrefix: AssertEqual<ConstantKey<"2fa">, "V2fa"> = true;
const _assertKeyUpperSnake: AssertEqual<ConstantKey<"NOT_FOUND">, "NotFound"> = true;
const _assertKeyCamelDigit: AssertEqual<ConstantKey<"foo2Bar">, "Foo2Bar"> = true;
const _assertKeyAllSep: AssertEqual<ConstantKey<"---">, "---"> = true;
void [
  _assertKeyObjectUpsert,
  _assertKeyZhCn,
  _assertKeyP1,
  _assertKeyHardDelete,
  _assertKeyOwnerAuthored,
  _assertKeySavedView,
  _assertKeyWorkItem,
  _assertKeyDigitPrefix,
  _assertKeyUpperSnake,
  _assertKeyCamelDigit,
  _assertKeyAllSep,
];

function acceptsTupleEnum<const T extends readonly [string, ...string[]]>(tuple: T): T {
  return tuple;
}

describe("domain-literals", () => {
  test("maps literal values to PascalCase byKey matching ConstantKey<S>", () => {
    const sample = defineLiteralSet([
      "object.upsert",
      "zh-CN",
      "p1",
      "hard_delete",
      "owner_authored",
      "savedView",
      "WorkItem",
      "2fa",
      "NOT_FOUND",
      "foo2Bar",
    ]);

    expect(sample.byKey).toEqual({
      ObjectUpsert: "object.upsert",
      ZhCn: "zh-CN",
      P1: "p1",
      HardDelete: "hard_delete",
      OwnerAuthored: "owner_authored",
      SavedView: "savedView",
      WorkItem: "WorkItem",
      V2fa: "2fa",
      NotFound: "NOT_FOUND",
      Foo2Bar: "foo2Bar",
    });
    expect(sample.values).toEqual([
      "object.upsert",
      "zh-CN",
      "p1",
      "hard_delete",
      "owner_authored",
      "savedView",
      "WorkItem",
      "2fa",
      "NOT_FOUND",
      "foo2Bar",
    ]);
    expect(sample.set.size).toBe(10);
    expect(sample.set.has("zh-CN")).toBe(true);
  });

  test("freezes the returned LiteralSet, values, and byKey", () => {
    const kinds = defineLiteralSet(["outline", "article", "clip"]);
    expect(Object.isFrozen(kinds)).toBe(true);
    expect(Object.isFrozen(kinds.values)).toBe(true);
    expect(Object.isFrozen(kinds.byKey)).toBe(true);
  });

  test("is() narrows unknown values strictly", () => {
    const kinds = defineLiteralSet(["outline", "article", "clip"]);
    const raw: unknown = "outline";
    expect(kinds.is(raw)).toBe(true);
    if (kinds.is(raw)) {
      const narrowed: "outline" | "article" | "clip" = raw;
      expect(narrowed).toBe("outline");
    }
    expect(kinds.is("other")).toBe(false);
    expect(kinds.is(null)).toBe(false);
    expect(kinds.is(42)).toBe(false);
    expect(kinds.is(undefined)).toBe(false);
    expect(kinds.is("__proto__")).toBe(false);
  });

  test("fails fast on empty arrays, duplicate values, and duplicate keys; normalizes proto-like names", () => {
    expect(() => {
      Reflect.apply(defineLiteralSet, undefined, [[]]);
    }).toThrow(/at least one literal value/);
    expect(() => defineLiteralSet(["dup", "dup"])).toThrow(/Duplicate literal value/);
    expect(() => defineLiteralSet(["foo_bar", "foo-bar"])).toThrow(/Duplicate constant key/);
    const protoSafe = defineLiteralSet(["__proto__", "constructor"]);
    expect(protoSafe.byKey).toEqual({
      Proto: "__proto__",
      Constructor: "constructor",
    });
    expect(Object.getPrototypeOf(protoSafe.byKey)).toBe(Object.prototype);
  });

  test("defineLiteralSubset preserves caller order and rejects non-members", () => {
    const parent = defineLiteralSet(["backlog", "planned", "in_progress", "done"]);
    const ordered = defineLiteralSubset(parent, ["in_progress", "planned"]);
    expect(ordered.values).toEqual(["in_progress", "planned"]);
    expect(ordered.byKey).toEqual({
      InProgress: "in_progress",
      Planned: "planned",
    });
    expect(ordered.is("in_progress")).toBe(true);
    expect(ordered.is("backlog")).toBe(false);

    expect(() =>
      // @ts-expect-error invalid value outside parent LiteralSet
      defineLiteralSubset(parent, ["in_progress", "unknown_status"]),
    ).toThrow(/not a member of parent LiteralSet/);
  });

  test("assertNever throws descriptive error with and without context", () => {
    const value = "unexpected" as never;
    expect(() => assertNever(value)).toThrow("Unexpected exhaustive value: unexpected");
    expect(() => assertNever(value, "DocumentKind")).toThrow(
      "Unexpected exhaustive value (DocumentKind): unexpected",
    );
  });

  test("values tuple works directly with Zod v4 z.enum and Drizzle-style tuple constraints", () => {
    const kinds: LiteralSet<readonly ["outline", "article", "clip"]> = defineLiteralSet([
      "outline",
      "article",
      "clip",
    ]);
    const tuple = acceptsTupleEnum(kinds.values);
    expect(tuple).toEqual(["outline", "article", "clip"]);

    const schema = z.enum(kinds.values);
    expect(schema.parse("article")).toBe("article");
    expect(schema.safeParse("video").success).toBe(false);
  });

  test("Phase 1A B-group LiteralSets are exported from root and pure subpaths with expected values", async () => {
    const pureMod = await import("./pure.ts");
    const rootMod = await import("./index.ts");
    const expectedSets = {
      DOCUMENT_AUTOSAVE_STATUSES: ["idle", "saving", "saved", "unsaved"],
      MOBILE_TASKS_VIEW_MODES: ["list", "agenda", "unscheduled"],
      MOBILE_TAB_KEYS: ["daily", "tasks", "inbox", "library"],
      SPACE_HUB_TABS: ["docs", "tasks", "projects", "collab"],
    } as const;
    for (const [name, expectedValues] of Object.entries(expectedSets)) {
      const pureSet = pureMod[name as keyof typeof pureMod] as {
        readonly values: readonly string[];
      };
      const rootSet = rootMod[name as keyof typeof rootMod] as {
        readonly values: readonly string[];
      };
      expect(pureSet).toBeDefined();
      expect(rootSet).toBe(pureSet);
      expect(pureSet.values).toEqual(expectedValues);
      expect(Object.isFrozen(pureSet)).toBe(true);
    }
    expect(pureMod.MOBILE_TAB_KEYS.values.every((key) => pureMod.PRIMARY_NAV_ITEM_IDS.is(key))).toBe(
      true,
    );
  });
});
