import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { Editor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorSurfaceContext } from "../../core/editor-surface-context.tsx";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ArticleEditor } from "../ArticleEditor.tsx";
import { AdeThreadChipExtension } from "../extensions/ade-thread-chip-extension.tsx";
import { AgentMentionExtension } from "../extensions/agent-mention.tsx";
import { InkadeCalloutExtension } from "../extensions/callout.ts";
import { InkadeCodeBlockExtension } from "../extensions/code-block.ts";
import { InkadeViewExtension } from "../extensions/inkade-view.ts";
import { InkadeSpeakerNoteExtension } from "../extensions/speaker-note.ts";

let domEnv: EditorDomEnv | null = null;
let activeRoot: Root | null = null;
let activeEditor: Editor | null = null;

function makeDoc(): DocumentRecord {
  return {
    id: asDocumentId("doc_nodeview_test"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    parentId: null,
    kind: "article",
    title: "NodeView Test",
    slug: "nodeview-test",
    dailyDate: null,
    contentMarkdown: "Body paragraph",
    contentText: "Body paragraph",
    excerpt: "Body paragraph",
    sourceUrl: null,
    sourceMeta: null,
    properties: {},
    tags: [],
    version: 1,
    syncVersion: 1,
    pinned: false,
    archivedAt: null,
    trashedAt: null,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    contentUpdatedAt: "2026-12-01T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
  } as unknown as DocumentRecord;
}

function makeBinding(): AdeThreadBinding {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: asThreadBindingId("bnd_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    target: { entityType: "document", entityId: "doc_nodeview_test" },
    targetTitle: "NodeView Test",
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: "thr_ext_1",
    deepLink: null,
    title: "Review Notes",
    status: "completed",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: now,
    createdAt: now,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    activities: [],
    pendingApproval: null,
    steeringQueue: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
  };
}

describe("W2-11 ArticleEditor direct-child selector, SpeakerNote not-typeset, and NodeView data-type", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (activeRoot) {
      act(() => {
        activeRoot!.unmount();
      });
      activeRoot = null;
    }
    if (activeEditor) {
      activeEditor.destroy();
      activeEditor = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("scopes borderless min-height to direct child ProseMirror instead of nested composers", async () => {
    activeRoot = createRoot(domEnv!.container);
    await act(async () => {
      activeRoot!.render(
        <InkadeI18nProvider locale="en-US">
          <ArticleEditor borderless document={makeDoc()} hideTopChrome />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const proseHost = domEnv!.container.querySelector<HTMLElement>(".inkade-prose-host");
    expect(proseHost).not.toBeNull();
    expect(proseHost!.className).not.toContain("[&_.ProseMirror]:min-h-[12rem]");

    const editorContentWrapper = proseHost!.firstElementChild;
    expect(editorContentWrapper).not.toBeNull();
    expect(editorContentWrapper!.className).toContain("[&>.ProseMirror]:min-h-[12rem]");
  });

  it("renders not-typeset on SpeakerNote and data-type on Callout, AdeThreadChip, and AgentMention NodeViewWrappers", async () => {
    const binding = makeBinding();
    const editor = new Editor({
      extensions: [
        StarterKit,
        InkadeSpeakerNoteExtension,
        InkadeCalloutExtension,
        AdeThreadChipExtension.configure({
          getBindingById: (id) => (id === binding.id ? binding : undefined),
          onOpenBinding: () => {},
        }),
        AgentMentionExtension.configure({
          getBindingById: (id) => (id === binding.id ? binding : undefined),
          onOpenBinding: () => {},
        }),
      ],
      content: {
        type: "doc",
        content: [
          { type: "inkadeSpeakerNote", attrs: { note: "Presenter cue" } },
          {
            type: "inkadeCallout",
            attrs: { kind: "note", title: "Tip" },
            content: [{ type: "paragraph", content: [{ type: "text", text: "Inside callout" }] }],
          },
          {
            type: "paragraph",
            content: [
              {
                type: "adeThreadChip",
                attrs: {
                  bindingId: binding.id,
                  adeKind: "codex",
                  status: "completed",
                  title: "Review Notes",
                },
              },
              {
                type: "agentMention",
                attrs: { bindingId: binding.id, label: "Codex" },
              },
              {
                type: "agentMention",
                attrs: { bindingId: "bnd_missing", label: "OfflineAgent" },
              },
            ],
          },
        ],
      },
    });
    activeEditor = editor;

    activeRoot = createRoot(domEnv!.container);
    await act(async () => {
      activeRoot!.render(
        <InkadeI18nProvider locale="en-US">
          <EditorSurfaceContext.Provider
            value={{
              theme: "light",
              readOnly: true,
              workspaceDocs: [],
              spaces: [],
              bindings: [binding],
            }}
          >
            <EditorContent editor={editor} />
          </EditorSurfaceContext.Provider>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const speakerNote = domEnv!.container.querySelector<HTMLElement>(
      '[data-type="inkade-speaker-note"]',
    );
    expect(speakerNote).not.toBeNull();
    expect(speakerNote!.className).toContain("not-typeset");
    expect(speakerNote!.className).toContain("border-dashed");

    const callout = domEnv!.container.querySelector<HTMLElement>('[data-type="inkade-callout"]');
    expect(callout).not.toBeNull();
    expect(callout!.getAttribute("data-node-view-wrapper")).not.toBeNull();

    const chip = domEnv!.container.querySelector<HTMLElement>('[data-type="ade-thread-chip"]');
    expect(chip).not.toBeNull();
    expect(chip!.getAttribute("data-node-view-wrapper")).not.toBeNull();

    const mentions = Array.from(
      domEnv!.container.querySelectorAll<HTMLElement>('[data-type="agent-mention"]'),
    );
    // Exactly 2 mention nodes (interactive button variant + static span variant), each on NodeViewWrapper only.
    expect(mentions).toHaveLength(2);
    for (const mention of mentions) {
      expect(mention.getAttribute("data-node-view-wrapper")).not.toBeNull();
    }
    expect(mentions[0]!.querySelector("button")).not.toBeNull();
    expect(mentions[1]!.querySelector("span")).not.toBeNull();
  });

  it("uses semantic brand token instead of raw violet palette on important callouts", async () => {
    const editor = new Editor({
      extensions: [StarterKit, InkadeCalloutExtension],
      content: {
        type: "doc",
        content: [
          {
            type: "inkadeCallout",
            attrs: { kind: "important", title: "Critical" },
            content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }],
          },
        ],
      },
    });
    activeEditor = editor;

    activeRoot = createRoot(domEnv!.container);
    await act(async () => {
      activeRoot!.render(
        <InkadeI18nProvider locale="en-US">
          <EditorSurfaceContext.Provider
            value={{ theme: "light", readOnly: true, workspaceDocs: [], spaces: [] }}
          >
            <EditorContent editor={editor} />
          </EditorSurfaceContext.Provider>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const callout = domEnv!.container.querySelector<HTMLElement>(
      '[data-type="inkade-callout"][data-callout="important"]',
    );
    expect(callout).not.toBeNull();
    expect(callout!.innerHTML).not.toContain("violet-");
    expect(callout!.innerHTML).toContain("text-brand-subtle-foreground");
  });

  it("supports Escape and Cancel to revert embedded YAML drafts and aligns CodeBlock font size to text-sm", async () => {
    const originalYaml = "mode: table\nlimit: 5";
    const editor = new Editor({
      extensions: [
        StarterKit.configure({ codeBlock: false }),
        InkadeViewExtension,
        InkadeCodeBlockExtension,
      ],
      content: {
        type: "doc",
        content: [
          { type: "inkadeView", attrs: { rawYaml: originalYaml } },
          {
            type: "codeBlock",
            attrs: { language: "ts" },
            content: [{ type: "text", text: "const x = 1;" }],
          },
        ],
      },
    });
    activeEditor = editor;

    activeRoot = createRoot(domEnv!.container);
    await act(async () => {
      activeRoot!.render(
        <InkadeI18nProvider locale="en-US">
          <EditorSurfaceContext.Provider
            value={{ theme: "light", readOnly: false, workspaceDocs: [], spaces: [] }}
          >
            <EditorContent editor={editor} />
          </EditorSurfaceContext.Provider>
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    // Code block editor matches reader text-sm (14px) instead of text-[13px]
    const codePre = domEnv!.container.querySelector<HTMLPreElement>('[data-slot="code-block-card"] pre');
    expect(codePre).not.toBeNull();
    expect(codePre!.className).toContain("text-sm");
    expect(codePre!.className).not.toContain("text-[13px]");

    // Open embedded YAML editor, mutate draft, press Escape -> reverts and closes
    const editBtn = domEnv!.container.querySelector<HTMLButtonElement>('button[aria-label="Edit YAML"]');
    expect(editBtn).not.toBeNull();
    await act(async () => {
      editBtn!.click();
      await Promise.resolve();
    });
    const textarea = domEnv!.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="inkade-view-yaml-editor"] textarea',
    );
    expect(textarea).not.toBeNull();
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      nativeSetter?.call(textarea, "mode: cards");
      textarea!.dispatchEvent(new Event("input", { bubbles: true }));
      textarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(domEnv!.container.querySelector('[data-testid="inkade-view-yaml-editor"]')).toBeNull();
    expect(editor.getJSON().content?.[0]?.attrs?.["rawYaml"]).toBe(originalYaml);

    // Reopen -> draft must be reverted to originalYaml; mutate and click Cancel -> reverts and closes
    await act(async () => {
      editBtn!.click();
      await Promise.resolve();
    });
    const reopenedTextarea = domEnv!.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="inkade-view-yaml-editor"] textarea',
    );
    expect(reopenedTextarea?.value).toBe(originalYaml);
    await act(async () => {
      nativeSetter?.call(reopenedTextarea, "mode: board");
      reopenedTextarea!.dispatchEvent(new Event("input", { bubbles: true }));
      domEnv!.container.querySelector<HTMLButtonElement>('[data-testid="inkade-view-yaml-cancel"]')?.click();
      await Promise.resolve();
    });
    expect(domEnv!.container.querySelector('[data-testid="inkade-view-yaml-editor"]')).toBeNull();
    expect(editor.getJSON().content?.[0]?.attrs?.["rawYaml"]).toBe(originalYaml);
  });
});
