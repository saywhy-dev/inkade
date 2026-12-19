import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  clearStoredEmergencyArticleDraft,
  isPriorSessionEmergencyDraft,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
} from "./unload-draft-persistence.ts";

const WORKSPACE_SCOPE = "https://draft-session-meta.test";
const DOC_ID = asDocumentId("doc_session_meta_1");

describe("unload-draft-persistence session metadata", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOC_ID);
    harness?.cleanup();
    harness = null;
  });

  it("round-trips optional sessionId and mountEpoch and normalizes invalid values", () => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });

    expect(
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOC_ID,
        baseVersion: 2,
        cleanMarkdown: "base",
        contentMarkdown: "edited",
        updatedAt: "2026-12-19T05:00:00.000Z",
        sessionId: "  sess-42  ",
        mountEpoch: 3.9,
      }),
    ).toBe(true);
    const saved = readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOC_ID);
    expect(saved?.sessionId).toBe("sess-42");
    expect(saved?.mountEpoch).toBe(3);

    expect(
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOC_ID,
        baseVersion: 2,
        cleanMarkdown: "base",
        contentMarkdown: "edited",
        updatedAt: "2026-12-19T05:00:01.000Z",
        sessionId: "   ",
        mountEpoch: Number.NaN,
      }),
    ).toBe(true);
    const normalized = readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOC_ID);
    expect(normalized?.sessionId).toBeUndefined();
    expect(normalized?.mountEpoch).toBeUndefined();
  });

  it("treats legacy drafts without sessionId as recoverable prior-session crash drafts", () => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE, locale: "en-US" });
    const key = `inkade:doc-emergency-draft:v1:${WORKSPACE_SCOPE}:${DOC_ID}`;
    window.localStorage.setItem(
      key,
      JSON.stringify({
        documentId: DOC_ID,
        baseVersion: 1,
        cleanMarkdown: "server",
        contentMarkdown: "legacy crash text",
        updatedAt: "2026-12-19T04:00:00.000Z",
      }),
    );

    const legacy = readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOC_ID);
    expect(legacy).not.toBeNull();
    expect(legacy?.sessionId).toBeUndefined();
    expect(legacy?.mountEpoch).toBeUndefined();
    expect(isPriorSessionEmergencyDraft(legacy!, "active-sess")).toBe(true);
    expect(isPriorSessionEmergencyDraft({ sessionId: "other-sess" }, "active-sess")).toBe(true);
    expect(isPriorSessionEmergencyDraft({ sessionId: "active-sess" }, "active-sess")).toBe(false);
  });
});
