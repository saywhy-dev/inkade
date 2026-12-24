import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveRegion, useLiveAnnounce } from "./live-announcer.tsx";

describe("live-announcer", () => {
  it("renders polite status and assertive alert live regions as sr-only", () => {
    const politeHtml = renderToStaticMarkup(
      React.createElement(LiveRegion, { message: "Accepted change 1", announcementKey: 1 }),
    );
    expect(politeHtml).toContain('role="status"');
    expect(politeHtml).toContain('aria-live="polite"');
    expect(politeHtml).toContain('aria-atomic="true"');
    expect(politeHtml).toContain("sr-only");
    expect(politeHtml).toContain("Accepted change 1");

    const assertiveHtml = renderToStaticMarkup(
      React.createElement(LiveRegion, {
        message: "Error occurred",
        politeness: "assertive",
        announcementKey: 2,
      }),
    );
    expect(assertiveHtml).toContain('role="alert"');
    expect(assertiveHtml).toContain('aria-live="assertive"');
  });

  it("increments announcement key when announcing identical consecutive messages", () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const root = createRoot(dom.window.document.getElementById("root") as HTMLElement);
    const latestRef: { current: ReturnType<typeof useLiveAnnounce> | null } = { current: null };
    function Probe() {
      const api = useLiveAnnounce();
      latestRef.current = api;
      return React.createElement(LiveRegion, {
        message: api.message,
        politeness: api.politeness,
        announcementKey: api.seq,
      });
    }
    try {
      act(() => {
        root.render(React.createElement(Probe));
      });
      act(() => {
        latestRef.current?.announce("Done");
      });
      const firstSeq = latestRef.current ? latestRef.current.seq : -1;
      expect(dom.window.document.body.textContent).toBe("Done");
      act(() => {
        latestRef.current?.announce("Done");
      });
      expect(latestRef.current ? latestRef.current.seq : -1).toBe(firstSeq + 1);
      act(() => {
        latestRef.current?.clear();
      });
      expect(dom.window.document.body.textContent).toBe("");
    } finally {
      act(() => {
        root.unmount();
      });
      dom.window.close();
      Object.assign(globalThis, prevGlobals);
    }
  });
});
