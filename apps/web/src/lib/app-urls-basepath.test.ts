import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  buildAbsoluteAppUrl,
  buildAppAttachmentDownloadUrl,
  buildPublicShareUrl,
  resolveWebAppBaseUrl,
} from "./public-urls.ts";
import {
  buildGardenPublicUrl,
  buildGardenRssUrl,
} from "../components/digital-garden/DigitalGardenStatusBanner.tsx";

describe("absolute origin + basePath URL construction", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    delete window.__INKADE_BASE_PATH__;
    harness?.cleanup();
    harness = null;
  });

  it("prefixes shared docs, share links, gardens, feeds, and attachments with origin + basePath", () => {
    harness = installWebDomHarness({ url: "https://notes.example/notes/daily", locale: "en-US" });
    window.__INKADE_BASE_PATH__ = "/notes";

    expect(resolveWebAppBaseUrl()).toBe("https://notes.example/notes");
    expect(buildAbsoluteAppUrl("/docs/doc_abc")).toBe("https://notes.example/notes/docs/doc_abc");
    expect(buildPublicShareUrl(resolveWebAppBaseUrl(), "tok/1")).toBe(
      "https://notes.example/notes/share/tok%2F1",
    );
    expect(buildGardenPublicUrl("digital garden")).toBe(
      "https://notes.example/notes/site/digital%20garden",
    );
    expect(buildGardenRssUrl("digital garden")).toBe(
      "https://notes.example/notes/site/digital%20garden/feed.xml",
    );
    expect(buildAppAttachmentDownloadUrl("att_1")).toBe(
      "https://notes.example/notes/api/v1/attachments/att_1/download",
    );
  });

  it("keeps root-deployed URLs unprefixed and avoids duplicate slashes", () => {
    harness = installWebDomHarness({ url: "https://notes.example/daily", locale: "en-US" });
    expect(resolveWebAppBaseUrl()).toBe("https://notes.example");
    expect(buildAbsoluteAppUrl("docs/doc_root")).toBe("https://notes.example/docs/doc_root");
    expect(buildPublicShareUrl(resolveWebAppBaseUrl(), "tok")).toBe(
      "https://notes.example/share/tok",
    );
  });
});
