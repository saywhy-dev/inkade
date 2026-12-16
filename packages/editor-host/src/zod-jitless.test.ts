import { describe, expect, test } from "bun:test";
import "./zod-jitless.ts";
import { createDocumentInputSchema } from "@inkade/core";
import { z } from "zod";
import { globalConfig } from "zod/v4/core";

describe("zod-jitless CSP guard", () => {
  test("configures Zod v4 jitless globally and validates schemas without Function() eval", () => {
    expect(globalConfig.jitless).toBe(true);

    const OriginalFunction = globalThis.Function;
    let evalConstructs = 0;
    const BlockingFunction = new Proxy(OriginalFunction, {
      construct() {
        evalConstructs += 1;
        throw new Error("CSP script-src 'self' forbids dynamic Function()");
      },
      apply() {
        evalConstructs += 1;
        throw new Error("CSP script-src 'self' forbids dynamic Function()");
      },
    });

    Object.defineProperty(globalThis, "Function", {
      value: BlockingFunction,
      configurable: true,
      writable: true,
    });

    try {
      const localSchema = z.object({
        title: z.string().min(1),
        count: z.number().int().nonnegative(),
      });
      expect(localSchema.parse({ title: "CSP Safe", count: 3 })).toEqual({
        title: "CSP Safe",
        count: 3,
      });

      const docParsed = createDocumentInputSchema.safeParse(
        {
          spaceId: "spc_01arz3ndektsv4rrffq69g5fav",
          kind: "article",
          title: "Offline Sync",
        },
        { jitless: true },
      );
      expect(docParsed.success).toBe(true);
      expect(evalConstructs).toBe(0);
    } finally {
      Object.defineProperty(globalThis, "Function", {
        value: OriginalFunction,
        configurable: true,
        writable: true,
      });
    }
  });
});
