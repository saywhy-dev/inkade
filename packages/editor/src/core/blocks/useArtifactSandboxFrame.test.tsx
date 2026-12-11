import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
  asDocumentArtifactId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  INKADE_ARTIFACT_CHANNEL,
  type ArtifactSandboxTicket,
  type SubmitArtifactCommentInput,
} from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import {
  useArtifactSandboxFrame,
  type UseArtifactSandboxFrameOptions,
} from "./useArtifactSandboxFrame.ts";
import { InkadeArtifactBlock } from "./InkadeArtifactBlock.tsx";
import { isRemoteProxyLoopbackSandbox } from "./artifact-sandbox-utils.ts";

let domEnv: EditorDomEnv | null = null;
let activeRoot: Root | null = null;

function makeTicket(overrides: Partial<ArtifactSandboxTicket> = {}): ArtifactSandboxTicket {
  const artifactId = overrides.artifactId ?? asDocumentArtifactId("art_sandbox_1");
  return {
    ticket: "atk_sandbox_1",
    artifactId,
    documentId: asDocumentId("doc_art_1"),
    title: "Revenue Chart",
    heightPx: 420,
    appOrigin: "http://localhost:3499",
    sandboxOrigin: "https://sandbox.inkade.test",
    sandboxUrl: "https://sandbox.inkade.test/a/art_sandbox_1?t=1",
    ttlSeconds: 60,
    sha256: "0".repeat(64),
    mode: "dev_localhost",
    sameSite: false,
    expiresAt: "2026-12-02T00:00:00.000Z",
    capabilities: { theme: true, sources: false, comment: true, network: "none" },
    sources: [],
    fallbackMarkdown: "Fallback body",
    ...overrides,
  };
}

interface MountedFrameHarness {
  readonly getState: () => ReturnType<typeof useArtifactSandboxFrame>;
  readonly postedMessages: Array<{ readonly data: unknown; readonly targetOrigin: string }>;
  readonly iframeWin: Window;
  readonly rerender: (override?: Partial<UseArtifactSandboxFrameOptions>) => Promise<void>;
  readonly unmount: () => Promise<void>;
}

async function mountSandboxFrame(
  initialOptions: UseArtifactSandboxFrameOptions,
): Promise<MountedFrameHarness> {
  const container = domEnv!.container;
  const root = createRoot(container);
  activeRoot = root;

  let latest!: ReturnType<typeof useArtifactSandboxFrame>;
  const postedMessages: Array<{ readonly data: unknown; readonly targetOrigin: string }> = [];
  const fakeIframeWindow = {
    postMessage(data: unknown, targetOrigin: string) {
      postedMessages.push({ data, targetOrigin });
    },
  } as unknown as Window;

  function Probe(props: UseArtifactSandboxFrameOptions) {
    const state = useArtifactSandboxFrame(props);
    latest = state;
    return (
      <iframe
        ref={(el) => {
          if (el) {
            Object.defineProperty(el, "contentWindow", {
              configurable: true,
              value: fakeIframeWindow,
            });
          }
          state.inlineIframeRef.current = el;
        }}
        title="sandbox-probe"
      />
    );
  }

  let currentOpts = initialOptions;
  const renderCurrent = async () => {
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <Probe {...currentOpts} />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
  };

  await renderCurrent();

  return {
    getState: () => latest,
    postedMessages,
    iframeWin: fakeIframeWindow,
    rerender: async (override = {}) => {
      currentOpts = { ...currentOpts, ...override };
      await renderCurrent();
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      activeRoot = null;
      return Promise.resolve();
    },
  };
}

function dispatchSandboxMessage(
  data: unknown,
  origin: string,
  source: Window | null,
): void {
  const event = new window.MessageEvent("message", {
    data,
    origin,
    source: source as MessageEventSource | null,
  });
  window.dispatchEvent(event);
}

describe("useArtifactSandboxFrame protocol security & lifecycle", () => {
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
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("rejects forged origin and mismatched event.source, clamps heights, and posts theme.sync only after artifact.ready", async () => {
    const artifactId = asDocumentArtifactId("art_sec_1");
    const ticket = makeTicket({ artifactId, sandboxOrigin: "https://sandbox.inkade.test" });
    const submittedComments: SubmitArtifactCommentInput[] = [];

    const harness = await mountSandboxFrame({
      artifactId,
      explicitTheme: "light",
      handshakeTimeoutMs: 5_000,
      onIssueTicket: () => Promise.resolve(ticket),
      onSubmitComment: (_id, input) => {
        submittedComments.push(input);
        return Promise.resolve({
          comment: {
            id: asEntityCommentId("cmt_art_1"),
            workspaceId: asWorkspaceId("ws_default"),
            spaceId: asSpaceId("spc_default"),
            targetType: "document",
            targetId: "doc_art_1",
            parentId: null,
            anchorKind: "text_quote",
            color: "sky",
            anchor: { quote: "Revenue Chart" },
            bodyMarkdown: input.handoffNote,
            status: "open",
            trustTier: "collaborator_input",
            authorType: "collaborator",
            authorId: null,
            authorName: input.authorName ?? "Collaborator",
            bindingId: null,
            wakeEventId: null,
            sentToAgentAt: null,
            resolvedAt: null,
            resolvedByType: null,
            version: 1,
            createdAt: "2026-12-02T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
            deletedAt: null,
          },
          binding: null,
          wakeEvent: null,
        });
      },
    });

    await waitForCondition(() => harness.getState().ticket !== null, {
      label: "ticket loaded",
    });

    // Theme must NEVER be posted before `artifact.ready` arrives
    expect(harness.postedMessages).toHaveLength(0);
    await harness.rerender({ explicitTheme: "dark" });
    expect(harness.postedMessages).toHaveLength(0);

    // 1. Forged origin from the real iframe window -> dropped
    act(() => {
      dispatchSandboxMessage(
        { channel: INKADE_ARTIFACT_CHANNEL, artifactId, type: "artifact.ready" },
        "https://evil.attacker.test",
        harness.iframeWin,
      );
    });
    expect(harness.getState().handshakeReady).toBe(false);
    expect(harness.postedMessages).toHaveLength(0);

    // 2. Matching origin from a different window (mismatched event.source) -> dropped
    const impostorWin = { postMessage: () => {} } as unknown as Window;
    act(() => {
      dispatchSandboxMessage(
        { channel: INKADE_ARTIFACT_CHANNEL, artifactId, type: "artifact.ready" },
        ticket.sandboxOrigin,
        impostorWin,
      );
    });
    expect(harness.getState().handshakeReady).toBe(false);
    expect(harness.postedMessages).toHaveLength(0);

    // 3. Valid artifact.ready unlocks handshakeReady and immediately posts theme.sync
    act(() => {
      dispatchSandboxMessage(
        { channel: INKADE_ARTIFACT_CHANNEL, artifactId, type: "artifact.ready" },
        ticket.sandboxOrigin,
        harness.iframeWin,
      );
    });
    expect(harness.getState().handshakeReady).toBe(true);
    expect(harness.postedMessages).toHaveLength(1);
    expect(harness.postedMessages[0]?.targetOrigin).toBe(ticket.sandboxOrigin);
    expect(harness.postedMessages[0]?.data).toMatchObject({
      channel: INKADE_ARTIFACT_CHANNEL,
      artifactId,
      type: "theme.sync",
      payload: { mode: "dark" },
    });

    // 4. Subsequent theme changes post theme.sync now that window is ready
    await harness.rerender({ explicitTheme: "light" });
    expect(harness.postedMessages).toHaveLength(2);
    expect(harness.postedMessages[1]?.data).toMatchObject({
      type: "theme.sync",
      payload: { mode: "light" },
    });

    // 5. Out-of-bounds and NaN heights are strictly clamped
    act(() => {
      dispatchSandboxMessage(
        {
          channel: INKADE_ARTIFACT_CHANNEL,
          artifactId,
          type: "artifact.height",
          payload: { heightPx: 10 },
        },
        ticket.sandboxOrigin,
        harness.iframeWin,
      );
    });
    expect(harness.getState().heightPx).toBe(ARTIFACT_MIN_HEIGHT_PX);

    act(() => {
      dispatchSandboxMessage(
        {
          channel: INKADE_ARTIFACT_CHANNEL,
          artifactId,
          type: "artifact.height",
          payload: { heightPx: 999_999 },
        },
        ticket.sandboxOrigin,
        harness.iframeWin,
      );
    });
    expect(harness.getState().heightPx).toBe(ARTIFACT_MAX_HEIGHT_PX);

    act(() => {
      dispatchSandboxMessage(
        {
          channel: INKADE_ARTIFACT_CHANNEL,
          artifactId,
          type: "artifact.height",
          payload: { heightPx: Number.NaN },
        },
        ticket.sandboxOrigin,
        harness.iframeWin,
      );
    });
    expect(harness.getState().heightPx).toBe(ARTIFACT_DEFAULT_HEIGHT_PX);
  });

  it("blocks artifact.comment submission when ticket.sameSite is true and replies ok:false", async () => {
    const artifactId = asDocumentArtifactId("art_samesite_1");
    const sameSiteTicket = makeTicket({
      artifactId,
      sameSite: true,
      sandboxOrigin: "http://localhost:4311",
    });
    let commentCalls = 0;

    const harness = await mountSandboxFrame({
      artifactId,
      handshakeTimeoutMs: 5_000,
      onIssueTicket: () => Promise.resolve(sameSiteTicket),
      onSubmitComment: () => {
        commentCalls += 1;
        return Promise.resolve({} as never);
      },
    });

    await waitForCondition(() => harness.getState().ticket !== null, {
      label: "sameSite ticket loaded",
    });

    // Same-site opaque sandbox frames emit origin "null"
    act(() => {
      dispatchSandboxMessage(
        {
          channel: INKADE_ARTIFACT_CHANNEL,
          artifactId,
          type: "artifact.comment",
          requestId: "req_same_1",
          payload: { handoffNote: "Fix KPI calculation" },
        },
        "null",
        harness.iframeWin,
      );
    });

    expect(commentCalls).toBe(0);
    expect(harness.postedMessages).toHaveLength(1);
    expect(harness.postedMessages[0]?.targetOrigin).toBe("*");
    expect(harness.postedMessages[0]?.data).toMatchObject({
      channel: INKADE_ARTIFACT_CHANNEL,
      artifactId,
      type: "artifact.comment.result",
      requestId: "req_same_1",
      ok: false,
    });
  });

  it("detects remote reverse-proxy loopback sandboxes and degrades handshake timeout into friendly fallback with source preview toggle", async () => {
    expect(
      isRemoteProxyLoopbackSandbox("http://art_1.sandbox.localhost:3456", "euanguo.getbb.app"),
    ).toBe(true);
    expect(
      isRemoteProxyLoopbackSandbox("http://art_1.sandbox.localhost:3456", "localhost"),
    ).toBe(false);

    const artifactId = asDocumentArtifactId("art_timeout_1");
    const ticket = makeTicket({
      artifactId,
      fallbackMarkdown: "## Snapshot Summary\n\n- Revenue: $120k",
    });

    const container = domEnv!.container;
    const root = createRoot(container);
    activeRoot = root;

    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <InkadeArtifactBlock
            artifactId={artifactId}
            handshakeTimeoutMs={15}
            headerExtra={<button data-testid="art-del" type="button">Delete</button>}
            onIssueTicket={() => Promise.resolve(ticket)}
            onUpdateHeight={() => undefined}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    // After timeout, visible iframe placeholder is replaced with friendly fallback card
    const fallbackCard = await waitForCondition(
      () => container.querySelector('[data-testid="inkade-artifact-fallback-card"]'),
      { label: "degraded fallback card after timeout" },
    );
    expect(fallbackCard).not.toBeNull();
    expect(container.querySelector('[data-testid="inkade-artifact-iframe"]')).toBeNull();
    const hiddenProbeIframe = container.querySelector("iframe");
    expect(hiddenProbeIframe?.className).toContain("hidden");
    expect(container.querySelectorAll(".bg-border\\/70").length).toBeGreaterThanOrEqual(2);

    const sourceToggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="inkade-artifact-source-toggle"]',
    );
    expect(sourceToggle).not.toBeNull();
    act(() => {
      sourceToggle?.click();
    });

    const sourcePreview = container.querySelector('[data-testid="inkade-artifact-source-preview"]');
    expect(sourcePreview?.textContent).toContain("## Snapshot Summary");

    // Under a remote reverse-proxy hostname, loopback sandboxes do not even mount an iframe
    domEnv!.dom.reconfigure({ url: "https://euanguo.getbb.app/" });
    try {
      const remoteTicket = makeTicket({
        artifactId: asDocumentArtifactId("art_remote_1"),
        sandboxOrigin: "http://art_remote_1.sandbox.localhost:3456",
        fallbackMarkdown: "Remote degraded fallback",
      });
      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <InkadeArtifactBlock
              artifactId="art_remote_1"
              handshakeTimeoutMs={5_000}
              onIssueTicket={() => Promise.resolve(remoteTicket)}
            />
          </InkadeI18nProvider>,
        );
        await flushEditorTasks();
      });
      const remoteNotice = await waitForCondition(
        () => container.querySelector('[data-testid="inkade-artifact-degraded-notice"]'),
        { label: "remote reverse-proxy fallback notice" },
      );
      expect(remoteNotice).not.toBeNull();
      expect(container.querySelector("iframe")).toBeNull();
    } finally {
      domEnv!.dom.reconfigure({ url: "http://localhost/" });
    }
  });
});
