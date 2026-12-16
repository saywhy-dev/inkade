import { describe, expect, test } from "bun:test";
import { openBrowserSqliteBackend } from "./wa-sqlite-backend.ts";

describe("Wave 1C multi-tab OPFS -> IDB split-brain guard", () => {
  test("refuses silent IDB fallback when another tab holds the OPFS namespace lock", async () => {
    let idbCalls = 0;
    for (const errorName of ["NoModificationAllowedError", "InvalidStateError"]) {
      const err = Object.assign(new Error("OPFS access handle already locked"), { name: errorName });
      let caught: unknown = null;
      try {
        await openBrowserSqliteBackend(
          { namespace: "ns_split_brain", preferredVfs: "auto" },
          {
            probeOpfsSync: async () => Promise.resolve({ ok: true, reason: "ok" }),
            openSyncOpfsBackend: () => Promise.reject(err),
            openAsyncIdbBackend: () => {
              idbCalls += 1;
              return Promise.reject(new Error("should never open a fresh IDB database"));
            },
          },
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).name).toBe("OpfsNamespaceLockedError");
      expect((caught as Error).message).toContain("split-brain");
      expect((caught as Error).message).toContain(errorName);
    }
    expect(idbCalls).toBe(0);
  });

  test("refuses IDB fallback when OPFS probe reports a lock-held failure reason", async () => {
    let idbCalls = 0;
    let caught: unknown = null;
    try {
      await openBrowserSqliteBackend(
        { namespace: "ns_probe_locked", preferredVfs: "auto" },
        {
          probeOpfsSync: () =>
            Promise.resolve({
              ok: false,
              reason: "NoModificationAllowedError: lock held by another tab",
            }),
          openAsyncIdbBackend: () => {
            idbCalls += 1;
            return Promise.reject(new Error("must not fall back"));
          },
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("OpfsNamespaceLockedError");
    expect(idbCalls).toBe(0);
  });
});
