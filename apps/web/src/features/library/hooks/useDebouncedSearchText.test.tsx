import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { useDebouncedSearchText } from "./useDebouncedSearchText.ts";

describe("useDebouncedSearchText", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("only the settled query reaches the consumer, and an emptied query clears at once", async () => {
    const seen: string[] = [];
    const setQuery: { current: ((value: string) => void) | null } = { current: null };

    function Probe(): null {
      const [query, setLocalQuery] = useState("");
      seen.push(useDebouncedSearchText(query, 120));
      setQuery.current = setLocalQuery;
      return null;
    }

    const rendered = await renderWithApp(<Probe />);
    expect(seen.at(-1)).toBe("");

    await act(async () => {
      setQuery.current!("r");
      setQuery.current!("ro");
      setQuery.current!("roa");
      await Promise.resolve();
    });
    // The intermediate values never reach the query key.
    expect(seen.at(-1)).toBe("");

    await waitForCondition(() => seen.at(-1) === "roa", { timeoutMs: 2000 });
    expect(seen).not.toContain("r");
    expect(seen).not.toContain("ro");

    await act(async () => {
      setQuery.current!("");
      await Promise.resolve();
    });
    expect(seen.at(-1)).toBe("");

    await rendered.unmount();
  });
});
