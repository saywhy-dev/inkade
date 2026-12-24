import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  clearStoredNewDocDraft,
  readStoredNewDocDraft,
  writeStoredNewDocDraft,
} from "./new-doc-draft.ts";
import { buildInitialDraftState } from "../docs/document-draft-persistence.ts";
import {
  createDocumentIdempotencyKey,
  hasNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
  resolveActiveNewDocDraftKey,
} from "./new-doc-draft-session.ts";

const SCOPE = "http://127.0.0.1:1";

describe("new document draft idempotency & stale-draft isolation", () => {
  let harness: WebDomHarness;
  beforeEach(() => {
    harness = installWebDomHarness();
    window.localStorage.clear();
  });
  afterEach(() => {
    harness.cleanup();
  });

  test("a bare /docs/new gets a unique draft key instead of the global 'default' key", () => {
    const first = resolveActiveNewDocDraftKey(SCOPE);
    const second = resolveActiveNewDocDraftKey(SCOPE);
    expect(first).not.toBe("default");
    expect(second).toBe(first);

    window.localStorage.clear();
    const third = resolveActiveNewDocDraftKey(SCOPE);
    expect(third).not.toBe(first);
    expect(createDocumentIdempotencyKey(third)).toBe(`draft_${third}`);
  });

  test("explicit draft keys from navigation are preserved", () => {
    expect(resolveActiveNewDocDraftKey(SCOPE, "  draft_explicit_42  ")).toBe("draft_explicit_42");
  });

  test("a draft whose create was dispatched is never restored or reused", () => {
    const key = resolveActiveNewDocDraftKey(SCOPE);
    writeStoredNewDocDraft(SCOPE, {
      draftKey: key,
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "上次的残稿",
      contentMarkdown: "# 上次的残稿\n\n旧正文",
      tags: [],
      properties: null,
      updatedAt: new Date().toISOString(),
    });
    expect(readStoredNewDocDraft(SCOPE, key)?.title).toBe("上次的残稿");

    markNewDocDraftCreateStarted(SCOPE, key);
    expect(hasNewDocDraftCreateStarted(SCOPE, key)).toBe(true);

    // Boot order: the active-key resolver rotates first, before the draft state is rebuilt.
    const next = resolveActiveNewDocDraftKey(SCOPE);
    expect(next).not.toBe(key);
    expect(readStoredNewDocDraft(SCOPE, next)).toBeNull();
    expect(hasNewDocDraftCreateStarted(SCOPE, next)).toBe(false);

    // An explicit stale draftKey in the URL is also rejected on restore.
    writeStoredNewDocDraft(SCOPE, {
      draftKey: key,
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "上次的残稿",
      contentMarkdown: "# 上次的残稿\n\n旧正文",
      tags: [],
      properties: null,
      updatedAt: new Date().toISOString(),
    });
    markNewDocDraftCreateStarted(SCOPE, key);
    const restored = buildInitialDraftState({ key, workspaceScope: SCOPE, spaces: [] });
    expect(restored.restoredFromStorage).toBe(false);
    expect(restored.title).toBe("");
    expect(readStoredNewDocDraft(SCOPE, key)).toBeNull();

    clearStoredNewDocDraft(SCOPE, key);
    expect(hasNewDocDraftCreateStarted(SCOPE, key)).toBe(false);
    // F-P1-01: clearing a draft also clears its active key so the next /docs/new rotates to a fresh key
    const rotated = resolveActiveNewDocDraftKey(SCOPE);
    expect(rotated).not.toBe(key);
  });
});
