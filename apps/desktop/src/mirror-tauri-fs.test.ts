import { describe, expect, test } from "bun:test";
import {
  clearTauriMirrorAuthorizedState,
  createTauriMirrorFileSystem,
  type TauriMirrorInvoker,
} from "./mirror-tauri-fs.ts";

interface RecordedCall {
  readonly command: string;
  readonly args: Record<string, unknown> | undefined;
}

function createFakeInvoker(
  handlers: Readonly<Record<string, (args: Record<string, unknown> | undefined) => unknown>> = {},
): { readonly runtime: TauriMirrorInvoker; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    runtime: {
      invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
        calls.push({ command, args });
        const handler = handlers[command];
        const value = handler ? handler(args) : undefined;
        return Promise.resolve(value as T);
      },
    },
  };
}

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error("expected the operation to fail, but it resolved");
}

describe("Tauri desktop mirror filesystem", () => {
  test("requires an authorized root before touching any path", async () => {
    const { runtime, calls } = createFakeInvoker({
      mirror_authorize_root: (args) =>
        args?.["handle"] === "mph_valid_1" ? "/Users/me/mirror" : "",
    });
    const fs = createTauriMirrorFileSystem(runtime);

    const unauthorized = await captureError(() =>
      fs.writeFile("/Users/me/mirror/notes/a.md", "# a"),
    );
    expect(unauthorized.message).toContain("not been authorized");
    expect(calls).toEqual([]);

    const root = await fs.authorizeRoot("mph_valid_1");
    expect(root).toBe("/Users/me/mirror");
    expect(calls[0]).toEqual({
      command: "mirror_authorize_root",
      args: { handle: "mph_valid_1" },
    });
  });

  test("refuses paths outside the authorized root and forwards confined operations", async () => {
    const fileWrites: string[] = [];
    const { runtime, calls } = createFakeInvoker({
      mirror_authorize_root: () => "/Users/me/mirror",
      mirror_read_file: (args) => (args?.["path"] === "/Users/me/mirror/notes/a.md" ? "# a" : null),
      mirror_write_file: (args) => {
        fileWrites.push(String(args?.["path"]));
        return undefined;
      },
    });
    const fs = createTauriMirrorFileSystem(runtime);
    await fs.authorizeRoot("mph_valid_2");

    const traversal = await captureError(() =>
      fs.writeFile("/Users/me/mirror/../outside.md", "escape"),
    );
    expect(traversal.message).toContain("outside the authorized directory");
    const outside = await captureError(() => fs.writeFile("/Users/me/other/file.md", "escape"));
    expect(outside.message).toContain("outside the authorized directory");

    await fs.writeFile("/Users/me/mirror/notes/a.md", "# a");
    expect(await fs.readFile("/Users/me/mirror/notes/a.md")).toBe("# a");
    expect(fileWrites).toEqual(["/Users/me/mirror/notes/a.md"]);
    expect(calls.map((call) => call.command)).toEqual([
      "mirror_authorize_root",
      "mirror_write_file",
      "mirror_read_file",
    ]);
  });

  test("rejects an empty picker handle", async () => {
    const { runtime } = createFakeInvoker();
    const fs = createTauriMirrorFileSystem(runtime);
    const error = await captureError(() => fs.authorizeRoot("   "));
    expect(error.message).toContain("must be non-empty");
  });

  test("clearTauriMirrorAuthorizedState invokes mirror_clear_authorized_state and no-ops without runtime", async () => {
    await clearTauriMirrorAuthorizedState(null);
    const { runtime, calls } = createFakeInvoker();
    await clearTauriMirrorAuthorizedState(runtime);
    expect(calls).toEqual([
      { command: "mirror_clear_authorized_state", args: undefined },
    ]);
  });
});
