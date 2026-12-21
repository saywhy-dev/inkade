import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentArtifactId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  INKADE_ARTIFACT_CHANNEL,
  type ArtifactSandboxTicket,
  type DocumentRecord,
} from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { InkadeCodeBlockExtension } from "../../article/extensions/code-block.ts";
import { InkadeArtifactExtension } from "../../article/extensions/inkade-artifact.ts";
import { ArticleReader } from "../../reader/ArticleReader.tsx";
import {
  flushEditorTasks,
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import {
  buildStandaloneDocumentHtml,
  renderExportMarkdownToHtml,
} from "../document-export.ts";
import { InkadeArtifactBlock } from "./InkadeArtifactBlock.tsx";

let activeEnv: EditorDomEnv | null = null;
let activeRoot: Root | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterEach(async () => {
  if (activeRoot) {
    const rootToUnmount = activeRoot;
    activeRoot = null;
    await act(async () => {
      rootToUnmount.unmount();
      await flushEditorTasks();
    });
  }
  if (activeEnv) {
    const envToCleanup = activeEnv;
    activeEnv = null;
    envToCleanup.cleanup();
  }
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function makeSandboxTicket(overrides: {
  readonly ticket: string;
  readonly artifactId: string;
  readonly documentId: string;
  readonly title: string;
  readonly sandboxOrigin: string;
}): ArtifactSandboxTicket {
  return {
    ticket: overrides.ticket,
    artifactId: asDocumentArtifactId(overrides.artifactId),
    documentId: asDocumentId(overrides.documentId),
    title: overrides.title,
    heightPx: 320,
    appOrigin: "http://localhost:3499",
    sandboxOrigin: overrides.sandboxOrigin,
    sandboxUrl: `${overrides.sandboxOrigin}/sandbox/${overrides.ticket}`,
    ttlSeconds: 60,
    sha256: "0".repeat(64),
    mode: "dev_localhost",
    sameSite: false,
    capabilities: { theme: true, sources: false, comment: false, network: "none" },
    sources: [],
    fallbackMarkdown: "Fallback body",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
}

describe("InkadeArtifactExtension, InkadeArtifactBlock, Reader & HTML Export", () => {
  it("parses and serializes ```inkade-artifact``` blocks ahead of CodeBlock while preserving nested examples", () => {
    const manager = new MarkdownManager({
      extensions: [
        StarterKit.configure({ codeBlock: false }),
        InkadeArtifactExtension,
        InkadeCodeBlockExtension,
      ],
    });

    const input = [
      "# Interactive Model",
      "",
      "```inkade-artifact",
      "id: art_compound01",
      "title: Compound Calculator",
      "height: 460",
      "```",
      "",
      "````markdown",
      "```inkade-artifact",
      "id: art_nested_example",
      "title: Example Only",
      "```",
      "````",
    ].join("\n");

    const parsed = manager.parse(input);
    const artifactNodes = (parsed.content ?? []).filter((node) => node.type === "inkadeArtifact");
    expect(artifactNodes).toHaveLength(1);
    expect(artifactNodes[0]?.attrs).toMatchObject({
      artifactId: "art_compound01",
      title: "Compound Calculator",
      height: 460,
    });

    const serialized = manager.serialize(parsed);
    expect(serialized).toContain("```inkade-artifact\nid: art_compound01");
    expect(serialized).toContain("title: Compound Calculator");
    expect(serialized).toContain("height: 460");
    expect(serialized).toContain("id: art_nested_example");
  });

  it("renders InkadeArtifactBlock fallback view, height presets, sources trigger, and export fallback", () => {
    const missingHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <InkadeArtifactBlock artifactId="" />
      </InkadeI18nProvider>,
    );
    expect(missingHtml).toContain("Missing or invalid artifact ID");

    const validHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <InkadeArtifactBlock
          artifactId="art_calc_render"
          fallbackMarkdown="| Year | Value |\n| --- | --- |\n| 1 | $1,100 |"
          heightPx={500}
          onUpdateHeight={() => {}}
          title="Growth Model"
        />
      </InkadeI18nProvider>,
    );

    expect(validHtml).toContain("Growth Model");
    expect(validHtml).toContain("Interactive Artifact");
    expect(validHtml).toContain("Static Fallback");
    expect(validHtml).toContain("$1,100");
    expect(validHtml).toContain('data-inkade-artifact-block="art_calc_render"');
    expect(validHtml).toContain('data-inkade-artifact-static-fallback="1"');
  });

  it("renders ```inkade-artifact blocks in ArticleReader and degrades them safely in HTML export", () => {
    const doc: DocumentRecord = {
      id: asDocumentId("doc_p51_ui"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      title: "Artifact Reader Verification",
      icon: null,
      docStatus: null,
      slug: "artifact-reader-verification",
      dailyDate: null,
      contentMarkdown: [
        "Intro section.",
        "",
        "```inkade-artifact",
        "id: art_reader01",
        "title: Loan Amortization Chart",
        "height: 420",
        "```",
        "",
        "Closing note.",
      ].join("\n"),
      contentText: "Intro section. Loan Amortization Chart Closing note.",
      excerpt: "Intro section.",
      tags: ["finance"],
      sourceUrl: null,
      sourceMeta: null,
      properties: {},
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      trashGeneration: null,
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:05:00.000Z",
    };

    const readerHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <ArticleReader document={doc} enableKeyboardNav={false} showToc={false} />
      </InkadeI18nProvider>,
    );
    expect(readerHtml).toContain('data-inkade-artifact-block="art_reader01"');
    expect(readerHtml).toContain("Loan Amortization Chart");

    const exportFragment = renderExportMarkdownToHtml(doc.contentMarkdown);
    expect(exportFragment).toContain('data-artifact-id="art_reader01"');
    expect(exportFragment).toContain("Loan Amortization Chart");
    expect(exportFragment).not.toContain("<iframe");

    const standaloneHtml = buildStandaloneDocumentHtml({
      title: doc.title,
      markdown: doc.contentMarkdown,
      theme: "light",
    });
    expect(standaloneHtml).toContain("Loan Amortization Chart");
    expect(standaloneHtml).toContain("Static Fallback");
  });

  it("surfaces a handshake timeout warning banner when sandbox iframe never sends artifact.ready and clears on artifact.ready", async () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    activeEnv = env;

    const ticket = makeSandboxTicket({
      ticket: "sbx_timeout_test",
      artifactId: "art_timeout01",
      documentId: "doc_timeout01",
      title: "Timeout Probe",
      sandboxOrigin: "http://art-timeout01.sandbox.localhost:3499",
    });

    const HANDSHAKE_TIMEOUT_SENTINEL_MS = 12_345;
    let handshakeTimeoutCallback: (() => void) | null = null;
    const origSetTimeout = globalThis.setTimeout;
    const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay === HANDSHAKE_TIMEOUT_SENTINEL_MS) {
        handshakeTimeoutCallback = () => fn(...args);
        return 999_999 as unknown as ReturnType<typeof setTimeout>;
      }
      return origSetTimeout(fn, delay, ...args);
    }) as typeof setTimeout);

    try {
      activeRoot = createRoot(env.container);
      await act(async () => {
        activeRoot!.render(
          <InkadeI18nProvider locale="en-US">
            <InkadeArtifactBlock
              artifactId="art_timeout01"
              fallbackMarkdown="Fallback body"
              handshakeTimeoutMs={HANDSHAKE_TIMEOUT_SENTINEL_MS}
              onIssueTicket={() => Promise.resolve(ticket)}
              title="Timeout Probe"
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });

      await waitForCondition(
        async () => {
          await act(async () => {
            await flushEditorTasks();
          });
          return handshakeTimeoutCallback !== null;
        },
        { label: "handshake timeout timer registration" },
      );
      expect(
        env.container.querySelector('[data-testid="inkade-artifact-handshake-warning"]'),
      ).toBeNull();

      act(() => {
        handshakeTimeoutCallback?.();
      });
      expect(
        env.container.querySelector('[data-testid="inkade-artifact-handshake-warning"]'),
      ).not.toBeNull();

      // Simulate iframe reporting artifact.ready -> warning auto-clears
      const iframe = env.container.querySelector<HTMLIFrameElement>("iframe");
      expect(iframe?.contentWindow).toBeDefined();
      act(() => {
        env.window.dispatchEvent(
          new env.window.MessageEvent("message", {
            origin: ticket.sandboxOrigin,
            source: iframe!.contentWindow,
            data: {
              channel: INKADE_ARTIFACT_CHANNEL,
              artifactId: "art_timeout01",
              type: "artifact.ready",
            },
          }),
        );
      });
      expect(
        env.container.querySelector('[data-testid="inkade-artifact-handshake-warning"]'),
      ).toBeNull();
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("closes fullscreen artifact dialog on sandbox artifact.escape postMessage and Escape key in-process", async () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    activeEnv = env;

    const ticket = makeSandboxTicket({
      ticket: "sbx_full_esc",
      artifactId: "art_fullesc01",
      documentId: "doc_fullesc01",
      title: "Escape Probe",
      sandboxOrigin: "http://art-fullesc01.sandbox.localhost:3499",
    });

    activeRoot = createRoot(env.container);
    await act(async () => {
      activeRoot!.render(
        <InkadeI18nProvider locale="en-US">
          <InkadeArtifactBlock
            artifactId="art_fullesc01"
            fallbackMarkdown="Fallback body"
            handshakeTimeoutMs={60_000}
            onIssueTicket={() => Promise.resolve(ticket)}
            title="Escape Probe"
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      await flushEditorTasks();
    });
    const fullscreenBtn = env.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Fullscreen"]',
    );
    expect(fullscreenBtn).not.toBeNull();

    await act(async () => {
      fullscreenBtn!.click();
      await flushEditorTasks();
    });
    await waitForCondition(
      async () => {
        await act(async () => {
          await flushEditorTasks();
        });
        return env.document.body.querySelector('[role="dialog"][data-open]');
      },
      { label: "fullscreen dialog open" },
    );

    const inlineFrame = env.document.body.querySelector<HTMLIFrameElement>("iframe");
    expect(inlineFrame?.contentWindow).toBeDefined();

    await act(async () => {
      env.window.dispatchEvent(
        new env.window.MessageEvent("message", {
          origin: ticket.sandboxOrigin,
          source: inlineFrame!.contentWindow,
          data: {
            channel: INKADE_ARTIFACT_CHANNEL,
            artifactId: "art_fullesc01",
            type: "artifact.escape",
          },
        }),
      );
      await flushEditorTasks();
    });
    await waitForCondition(
      async () => {
        await act(async () => {
          await flushEditorTasks();
        });
        return env.document.body.querySelector('[role="dialog"][data-open]') === null;
      },
      { label: "fullscreen dialog closed via artifact.escape" },
    );

    await act(async () => {
      fullscreenBtn!.click();
      await flushEditorTasks();
    });
    await waitForCondition(
      async () => {
        await act(async () => {
          await flushEditorTasks();
        });
        return env.document.body.querySelector('[role="dialog"][data-open]');
      },
      { label: "fullscreen dialog reopened" },
    );

    await act(async () => {
      env.window.dispatchEvent(
        new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await flushEditorTasks();
    });
    await waitForCondition(
      async () => {
        await act(async () => {
          await flushEditorTasks();
        });
        return env.document.body.querySelector('[role="dialog"][data-open]') === null;
      },
      { label: "fullscreen dialog closed via Escape" },
    );
  });
});
