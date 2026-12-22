import { describe, expect, test } from "bun:test";
import { asDocumentId, InkadeError } from "@inkade/core";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { replayOrNull, restWriteCommand } from "./write-command.ts";

registerAutoCleanup();

describe("routes/v1/write-command", () => {
  test("replayOrNull returns the loaded value and fails closed to null when loading throws", async () => {
    expect(await replayOrNull(() => Promise.resolve({ id: "doc_1" }))).toEqual({ id: "doc_1" });
    expect(
      await replayOrNull(() => {
        throw new InkadeError("NOT_FOUND", "missing");
      }),
    ).toBeNull();
  });

  test("restWriteCommand preserves optional envelope fields and delegates commit to write", async () => {
    const harness = await createTestApp({ prefix: "inkade-write-cmd-", inMemory: true });
    const principal = makeOwnerPrincipal();
    const execCtx = createExecutionContext({ transport: "rest" });
    const postCommit = createPostCommitQueue();
    const minimal = restWriteCommand<{ readonly name: string }, { readonly ok: string }>({
      kind: "item.create",
      mutatesSync: true,
      write: (p, input, ctx) => {
        expect(p).toBe(principal);
        expect(ctx).toBe(execCtx);
        return Promise.resolve({ ok: input.name });
      },
    });
    expect(minimal.kind).toBe("item.create");
    expect(minimal.auditAction).toBeUndefined();
    expect(minimal.mutating).toBe(true);
    expect(minimal.mutatesSync).toBe(true);
    expect(minimal.pokeReason).toBeUndefined();
    expect(minimal.auditTarget).toBeUndefined();
    expect(
      await minimal.commit({
        principal,
        kernel: harness.instance.kernel,
        postCommit,
        input: { name: "alpha" },
        prepared: undefined,
        execCtx,
      }),
    ).toEqual({ ok: "alpha" });

    const full = restWriteCommand<{ readonly targetId: string }, { readonly done: boolean }>({
      kind: "item.probe",
      auditAction: "probe_item",
      mutating: false,
      mutatesSync: false,
      pokeReason: "system_write",
      auditTarget: (input) => ({ documentId: asDocumentId(input.targetId) }),
      write: () => Promise.resolve({ done: true }),
    });
    expect(full.auditAction).toBe("probe_item");
    expect(full.mutating).toBe(false);
    expect(full.mutatesSync).toBe(false);
    expect(full.pokeReason).toBe("system_write");
    expect(
      full.auditTarget?.({
        input: { targetId: "doc_target" },
        prepared: undefined,
      }),
    ).toEqual({ documentId: asDocumentId("doc_target") });
  });
});
