import { describe, expect, test } from "bun:test";
import { asSpaceId } from "./ids.ts";
import type { ScopeEffectiveSummary } from "./types/scope.ts";
import {
  isEntityTypePermitted,
  isSpacePermitted,
  resolveMobileWriteAccess,
} from "./write-access.ts";

function makeSummary(overrides: Partial<ScopeEffectiveSummary> = {}): ScopeEffectiveSummary {
  return {
    permission: "write",
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: false,
    ...overrides,
  };
}

describe("@inkade/core write-access SSOT", () => {
  test("isSpacePermitted fails closed when spaceIds is restricted and spaceId is missing", () => {
    const restricted = makeSummary({ allowedSpaceIds: [asSpaceId("spc_1")] });
    expect(isSpacePermitted(restricted, "spc_1")).toBe(true);
    expect(isSpacePermitted(restricted, "spc_2")).toBe(false);
    expect(isSpacePermitted(restricted, undefined)).toBe(false);
    expect(isSpacePermitted(restricted, null)).toBe(false);
    expect(isSpacePermitted(restricted, "")).toBe(false);

    expect(isSpacePermitted(makeSummary({ allowedSpaceIds: "*" }), undefined)).toBe(true);
    expect(isSpacePermitted(makeSummary({ allowedSpaceIds: [] }), "spc_1")).toBe(false);
  });

  test("canAppend* vs canWrite* enforce distinct rank thresholds and space/entity scoping", () => {
    const appendAccess = resolveMobileWriteAccess({
      isConnected: true,
      isOnline: true,
      effectiveSummary: makeSummary({
        permission: "append",
        allowedSpaceIds: [asSpaceId("spc_daily")],
        allowedEntityTypes: ["document", "custom:*"],
        denyHardDelete: true,
      }),
    });
    // Missing spaceId fails closed on top-level canAppend/canWrite
    expect(appendAccess.canAppend).toBe(false);
    expect(appendAccess.canWrite).toBe(false);
    expect(appendAccess.canAppendInSpace("spc_daily")).toBe(true);
    expect(appendAccess.canAppendInSpace("spc_other")).toBe(false);
    expect(appendAccess.canWriteInSpace("spc_daily")).toBe(false);
    expect(appendAccess.canAppendEntityType("custom:media")).toBe(true);
    expect(appendAccess.canAppendEntityType("task")).toBe(false);
    expect(appendAccess.canWriteEntityType("document")).toBe(false);
    expect(appendAccess.canHardDeleteInSpace("spc_daily")).toBe(false);

    const writeAccess = resolveMobileWriteAccess({
      isConnected: true,
      isOnline: true,
      effectiveSummary: makeSummary({
        permission: "write",
        allowedSpaceIds: [asSpaceId("spc_work")],
        allowedEntityTypes: ["task"],
        denyHardDelete: false,
      }),
      entityType: "task",
    });
    expect(writeAccess.canWrite).toBe(false);
    expect(writeAccess.canWriteInSpace("spc_work")).toBe(true);
    expect(writeAccess.canWriteInSpace(undefined)).toBe(false);
    expect(writeAccess.canHardDeleteInSpace("spc_work")).toBe(false);

    const adminScoped = resolveMobileWriteAccess({
      isConnected: true,
      isOnline: true,
      effectiveSummary: makeSummary({
        permission: "admin",
        allowedSpaceIds: [asSpaceId("spc_work")],
        allowedEntityTypes: ["document", "task"],
        denyHardDelete: false,
      }),
      entityType: "task",
    });
    expect(adminScoped.canHardDelete).toBe(false);
    expect(adminScoped.canHardDeleteInSpace("spc_work")).toBe(true);
    expect(adminScoped.canHardDeleteInSpace("spc_other")).toBe(false);

    const adminWithoutDocType = resolveMobileWriteAccess({
      isConnected: true,
      isOnline: true,
      effectiveSummary: makeSummary({
        permission: "admin",
        allowedSpaceIds: [asSpaceId("spc_work")],
        allowedEntityTypes: ["task"],
        denyHardDelete: false,
      }),
    });
    expect(adminWithoutDocType.canHardDeleteInSpace("spc_work")).toBe(false);
    expect(isEntityTypePermitted(makeSummary({ allowedEntityTypes: [] }), "task")).toBe(false);
  });
});
