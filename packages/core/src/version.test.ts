import { describe, expect, test } from "bun:test";
import rootPackage from "../../../package.json";
import { INKADE_VERSION } from "./index.ts";

describe("INKADE_VERSION single source of truth", () => {
  test("matches the root package.json release version", () => {
    expect(rootPackage.version).toBe(INKADE_VERSION);
    expect(INKADE_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  });
});
