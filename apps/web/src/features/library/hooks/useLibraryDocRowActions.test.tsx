import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { DocumentSummary } from "@inkade/core";
import { t } from "@inkade/i18n";
import { useMutation } from "@tanstack/react-query";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, WEB_TEST_ISO } from "../../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import type { EntityActionSpec } from "../../shell/entity-actions.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { useLibraryDocRowActions } from "./useLibraryDocRowActions.ts";

let dom: WebDomHarness | null = null;
let app: RenderedAppHandle | null = null;
const restores: Array<() => void> = [];

afterEach(async () => {
  while (restores.length > 0) {
    restores.pop()?.();
  }
  await app?.unmount();
  app = null;
  dom?.cleanup();
  dom = null;
});

function findAction(entries: readonly EntityActionSpec[], id: string): (() => void) | undefined {
  for (const entry of entries) {
    if (entry.kind === "item" && entry.id === id) return entry.onSelect;
    if (entry.kind === "sub") {
      const nested = findAction(entry.items, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

describe("useLibraryDocRowActions clipboard handling", () => {
  it("waits for clipboard write before showing success toast and reports failures without unhandled rejections", async () => {
    dom = installWebDomHarness();
    const docRecord = makeTestDoc();
    const docSummary: DocumentSummary = {
      id: docRecord.id,
      workspaceId: docRecord.workspaceId,
      spaceId: docRecord.spaceId,
      kind: docRecord.kind,
      title: docRecord.title,
      slug: docRecord.slug,
      dailyDate: null,
      excerpt: docRecord.excerpt,
      version: docRecord.version,
      trashedAt: null,
      properties: null,
      tags: [],
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      updatedAt: docRecord.updatedAt,
      createdAt: docRecord.createdAt,
      visibility: docRecord.visibility,
      trustTier: docRecord.trustTier,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      trashGeneration: null,
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/export")) {
        return Promise.resolve(
          new Response("# Exported Body", {
            status: 200,
            headers: { "content-type": "text/markdown" },
          }),
        );
      }
      if (url.includes("/share-links")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              shareLink: {
                id: "shr_test_1",
                workspaceId: docRecord.workspaceId,
                documentId: docRecord.id,
                token: "tok_share_abc",
                allowComments: false,
                expiresAt: null,
                revokedAt: null,
                createdByUserId: "usr_owner",
                createdAt: WEB_TEST_ISO,
              },
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const successSpy = spyOn(inkadeNotifier, "success").mockImplementation(() => undefined);
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => undefined);
    restores.push(() => successSpy.mockRestore());
    restores.push(() => errorSpy.mockRestore());

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    restores.push(() => process.off("unhandledRejection", onUnhandled));

    let resolveWrite!: () => void;
    let rejectWrite!: (err: unknown) => void;
    let nextWriteMode: "pending_resolve" | "reject" = "pending_resolve";
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const setClipboard = (clipboard: { writeText: (text: string) => Promise<void> } | undefined) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: clipboard,
      });
    };
    restores.push(() => {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    });
    setClipboard({
      writeText: () =>
        new Promise<void>((resolve, reject) => {
          if (nextWriteMode === "pending_resolve") {
            resolveWrite = resolve;
          } else {
            rejectWrite = reject;
          }
        }),
    });

    let capturedEntries: readonly EntityActionSpec[] = [];
    function Harness() {
      const noopSpace = useMutation({ mutationFn: (_v: { docId: typeof docRecord.id; spaceId: typeof docRecord.spaceId }) => Promise.resolve(docRecord) });
      const noopTags = useMutation({
        mutationFn: (_v: {
          readonly docId: typeof docRecord.id;
          readonly addTags?: readonly string[] | undefined;
          readonly removeTags?: readonly string[] | undefined;
        }) => Promise.resolve(docRecord),
      });
      const noopPin = useMutation({ mutationFn: (_v: { docId: typeof docRecord.id; pinned: boolean }) => Promise.resolve(docRecord) });
      const result = useLibraryDocRowActions({
        activeSpaces: [],
        allWorkspaceTags: [],
        isReadOnly: false,
        isLgUp: true,
        selectedDocId: null,
        splitDocId: null,
        setSplitDocId: () => undefined,
        quickMoveSpaceMutation: noopSpace,
        quickUpdateTagsMutation: noopTags,
        togglePinMutation: noopPin,
        navigation: {
          openDocument: () => undefined,
          openDaily: () => undefined,
          openSpace: () => undefined,
          openProjects: () => undefined,
          openProject: () => undefined,
          openLibrary: () => undefined,
          openGraph: () => undefined,
          openTasks: () => undefined,
          openInbox: () => undefined,
          openTrash: () => undefined,
          openSettings: () => undefined,
          openSidePeek: () => undefined,
          closeSidePeek: () => undefined,
        },
      });
      capturedEntries = result.buildMenuItems(docSummary);
      return null;
    }

    app = await renderWithApp(<Harness />, { client });

    // 1. copy-md: waits for clipboard promise to resolve before showing success toast.
    const onCopyMd = findAction(capturedEntries, "copy-md");
    expect(onCopyMd).toBeDefined();
    await act(async () => {
      onCopyMd?.();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(successSpy).not.toHaveBeenCalled();
    await act(async () => {
      resolveWrite();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(successSpy).toHaveBeenCalledWith(t("common.contextCopyMarkdown"), undefined);
    expect(errorSpy).not.toHaveBeenCalled();

    // 2. share: waits for clipboard promise to resolve; rejection surfaces copyFailed without unhandledRejection.
    successSpy.mockClear();
    errorSpy.mockClear();
    nextWriteMode = "reject";
    const onShare = findAction(capturedEntries, "share");
    expect(onShare).toBeDefined();
    act(() => {
      onShare?.();
    });
    await waitForCondition(() => typeof rejectWrite === "function", { timeoutMs: 1000 });
    expect(successSpy).not.toHaveBeenCalled();
    const copyErr = new Error("clipboard denied");
    await act(async () => {
      rejectWrite(copyErr);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(t("controlUi.copyFailed"), copyErr);
    expect(unhandled).toHaveLength(0);

    // 3. copy-md when navigator.clipboard is unavailable surfaces copyFailed instead of faking success.
    successSpy.mockClear();
    errorSpy.mockClear();
    setClipboard(undefined);
    await act(async () => {
      onCopyMd?.();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(t("controlUi.copyFailed"));
  });
});
