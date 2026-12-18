import { describe, expect, test } from "bun:test";
import {
  DOCUMENT_EXIT_FLUSH_REASON,
  exitDocumentWithFlush,
  resolveDocumentExitFallback,
  type DocumentExitNavigation,
  type FlushableCanvas,
} from "./editor-exit-navigation.ts";

interface RecordingNavigation extends DocumentExitNavigation {
  readonly calls: readonly string[];
}

function createNavigation(options: { readonly canGoBack: boolean }): RecordingNavigation {
  const calls: string[] = [];
  return {
    calls,
    canGoBack: () => options.canGoBack,
    back: () => {
      calls.push("back");
    },
    replace: (path) => {
      calls.push(`replace:${typeof path === "string" ? path : path.pathname}`);
    },
  };
}

function createCanvas(options: {
  readonly acked: boolean;
  readonly calls: string[];
}): FlushableCanvas {
  return {
    flushNow: (reason?: string) => {
      options.calls.push(`flush:${reason ?? "none"}`);
      return Promise.resolve(options.acked);
    },
  };
}

function createDeferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolveValue: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolveValue = resolve;
  });
  return {
    promise,
    resolve: (value: T) => resolveValue?.(value),
  };
}

describe("document exit flush gating (S12-P2-5)", () => {
  test("awaits the canvas flush_ack before navigating back", async () => {
    const calls: string[] = [];
    const navigation = createNavigation({ canGoBack: true });
    const flushDeferred = createDeferred<boolean>();
    const canvas: FlushableCanvas = {
      flushNow: (reason?: string) => {
        calls.push(`flush:${reason ?? "none"}`);
        return flushDeferred.promise;
      },
    };

    const exit = exitDocumentWithFlush({ canvas, isDirty: true, navigation });
    await Promise.resolve();

    // Navigation is still blocked while the canvas has not acked.
    expect(calls).toEqual([`flush:${DOCUMENT_EXIT_FLUSH_REASON}`]);
    expect(navigation.calls).toEqual([]);

    flushDeferred.resolve(true);
    expect(await exit).toBe(true);
    expect(navigation.calls).toEqual(["back"]);
  });

  test("navigates to /(tabs)/library by default or explicit Space fallback when there is no back stack", async () => {
    const calls: string[] = [];
    const navigation = createNavigation({ canGoBack: false });

    await exitDocumentWithFlush({
      canvas: createCanvas({ acked: true, calls }),
      isDirty: true,
      navigation,
    });

    expect(navigation.calls).toEqual(["replace:/(tabs)/library"]);

    const spaceNav = createNavigation({ canGoBack: false });
    await exitDocumentWithFlush({
      canvas: createCanvas({ acked: true, calls }),
      isDirty: false,
      navigation: spaceNav,
      fallback: resolveDocumentExitFallback("spc_research"),
    });
    expect(spaceNav.calls).toEqual(["replace:/space/spc_research"]);
    expect(resolveDocumentExitFallback(undefined)).toBe("/(tabs)/library");
    expect(resolveDocumentExitFallback("   ")).toBe("/(tabs)/library");
    expect(resolveDocumentExitFallback("spc/a b")).toBe("/space/spc%2Fa%20b");
  });

  test("still leaves the screen when the canvas never acks (timeout fallback)", async () => {
    const calls: string[] = [];
    const navigation = createNavigation({ canGoBack: true });
    const flushed: boolean[] = [];

    const acked = await exitDocumentWithFlush({
      canvas: createCanvas({ acked: false, calls }),
      isDirty: true,
      navigation,
      onFlushed: (result) => flushed.push(result),
    });

    expect(acked).toBe(false);
    expect(flushed).toEqual([false]);
    expect(navigation.calls).toEqual(["back"]);
  });

  test("skips the flush entirely for a clean document", async () => {
    const calls: string[] = [];
    const navigation = createNavigation({ canGoBack: true });

    await exitDocumentWithFlush({
      canvas: createCanvas({ acked: true, calls }),
      isDirty: false,
      navigation,
    });

    expect(calls).toEqual([]);
    expect(navigation.calls).toEqual(["back"]);
  });

  test("tolerates an absent canvas handle", async () => {
    const navigation = createNavigation({ canGoBack: true });

    expect(await exitDocumentWithFlush({ canvas: null, isDirty: true, navigation })).toBe(true);
    expect(navigation.calls).toEqual(["back"]);
  });
});
