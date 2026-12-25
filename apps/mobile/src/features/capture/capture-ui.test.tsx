import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS, useInkadeTranslation } from "@inkade/i18n";
import React, { act, useState } from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import type { CaptureContentInputRef } from "../../capture/capture-editor-types.ts";
import type { CaptureMediaAction } from "../../capture/native-media-adapter.ts";
import type { CaptureFormState } from "../../capture/useCaptureSubmission.ts";
import {
  CAPTURE_MORPH_MODES,
  isCaptureMorphMode,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../../lib/capture-intent.ts";
import { useAppStore } from "../../store/app-store.ts";
import { applyCaptureTemplate, type CaptureTemplateId } from "./capture-templates.ts";

let CaptureAccessoryToolbar: typeof import("./CaptureAccessoryToolbar.tsx").CaptureAccessoryToolbar;
let CaptureComposerBody: typeof import("./CaptureComposerBody.tsx").CaptureComposerBody;
let CaptureModalHeader: typeof import("./CaptureModalHeader.tsx").CaptureModalHeader;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ CaptureAccessoryToolbar } = await import("./CaptureAccessoryToolbar.tsx"));
  ({ CaptureComposerBody } = await import("./CaptureComposerBody.tsx"));
  ({ CaptureModalHeader } = await import("./CaptureModalHeader.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function CaptureChromeHarness({
  initialMode = "note",
  target = "daily",
  canSave = true,
  voiceRecording = false,
  onDismiss,
  onSubmit,
  onPhoto,
  onFile,
  onVoice,
}: {
  readonly initialMode?: CaptureMorphMode;
  readonly target?: CaptureTarget;
  readonly canSave?: boolean;
  readonly voiceRecording?: boolean;
  readonly onDismiss?: () => void;
  readonly onSubmit?: () => void;
  readonly onPhoto?: () => void;
  readonly onFile?: () => void;
  readonly onVoice?: () => void;
}): React.ReactElement {
  const [mode, setMode] = useState<CaptureMorphMode>(initialMode);
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [isPreview, setIsPreview] = useState(false);
  const [mediaBusyAction] = useState<CaptureMediaAction | null>(null);

  return (
    <>
      <CaptureModalHeader
        topInset={0}
        mode={mode}
        target={target}
        canSave={canSave}
        submitting={false}
        onDismiss={onDismiss ?? (() => undefined)}
        onSelectMode={setMode}
        onSubmit={onSubmit ?? (() => undefined)}
      />
      <CaptureAccessoryToolbar
        mode={mode}
        target={target}
        selectedSpaceName="Research"
        optionsExpanded={optionsExpanded}
        isPreview={isPreview}
        mediaBusyAction={mediaBusyAction}
        isVoiceRecording={voiceRecording}
        onToggleSpaceOptions={() => setOptionsExpanded((prev) => !prev)}
        onCommand={() => undefined}
        onTogglePreview={() => setIsPreview((prev) => !prev)}
        onPickPhoto={onPhoto ?? (() => undefined)}
        onPickFile={onFile ?? (() => undefined)}
        onToggleVoice={onVoice ?? (() => undefined)}
      />
    </>
  );
}

function ComposerHarness({
  initialMode = "note",
  initialTarget = "daily",
  initialContent = "",
  optionsExpanded = false,
  isOnline = true,
  supportsClipUrl,
  onOpenConnect,
  isVoiceRecording = false,
  hasQueuedVoice = false,
  mediaBusyAction = null,
}: {
  readonly initialMode?: CaptureMorphMode;
  readonly initialTarget?: CaptureTarget;
  readonly initialContent?: string;
  readonly optionsExpanded?: boolean;
  readonly isOnline?: boolean;
  readonly supportsClipUrl?: boolean | undefined;
  readonly onOpenConnect?: (() => void) | undefined;
  readonly isVoiceRecording?: boolean;
  readonly hasQueuedVoice?: boolean;
  readonly mediaBusyAction?: CaptureMediaAction | null;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [expanded, setExpanded] = useState(optionsExpanded);
  const [form, setForm] = useState<CaptureFormState>({
    mode: initialMode,
    target: initialTarget,
    content: initialContent,
    url: "",
    title: "",
    tagsRaw: "",
  });
  const contentInputRef = React.useRef<CaptureContentInputRef["current"]>(null);
  const setField = React.useCallback(
    <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );
  return (
    <CaptureComposerBody
      form={form}
      isOnline={isOnline}
      supportsClipUrl={supportsClipUrl}
      isPreview={false}
      optionsExpanded={expanded}
      clipboardUrl={null}
      visibleSpaces={[]}
      selectedSpace={null}
      defaultSpaceId={undefined}
      hasIncomingUrl={false}
      hasIncomingText={false}
      scrollPaddingBottom={120}
      mediaBusyAction={mediaBusyAction}
      isVoiceRecording={isVoiceRecording}
      hasQueuedVoice={hasQueuedVoice}
      contentInputRef={contentInputRef}
      onSetField={setField}
      onToggleOptions={() => setExpanded((prev) => !prev)}
      onSelectSpace={() => undefined}
      onApplyClipboardUrl={() => undefined}
      onOpenConnect={onOpenConnect}
      onChangeContent={(next) => setField("content", next)}
      onChangeSelection={() => undefined}
      onSelectTemplate={(templateId: CaptureTemplateId) => {
        setForm((prev) => ({
          ...prev,
          content: applyCaptureTemplate(prev.content, templateId, t),
        }));
      }}
    />
  );
}

describe("Capture polymorphic morph bar and composer chrome", () => {
  test("renders a single explicit note/task/article/outline morph bar with localized labels", async () => {
    expect(CAPTURE_MORPH_MODES).toEqual(["note", "task", "article", "outline"]);
    expect(isCaptureMorphMode("article")).toBe(true);
    expect(isCaptureMorphMode("clip")).toBe(false);
    const screen = await renderMobileScreen(<CaptureChromeHarness />);
    activeScreen = screen;

    expect(screen.getAllByTestId("capture-morph-bar")).toHaveLength(1);
    for (const mode of CAPTURE_MORPH_MODES) {
      expect(screen.getAllByTestId(`capture-morph-${mode}`)).toHaveLength(1);
    }
    expect(screen.queryByTestId("capture-target-daily")).toBeNull();
    expect(screen.queryByTestId("capture-target-inbox")).toBeNull();
    expect(screen.queryByTestId("capture-target-clip")).toBeNull();
    expect(screen.getByTestId("capture-morph-note").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("capture-morph-note").textContent).toContain(enUS.mobile.capture.morphNote);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(0);

    await screen.press(screen.getByTestId("capture-morph-task"));
    await screen.waitFor(() => screen.getByTestId("capture-morph-task").getAttribute("aria-selected") === "true");
    expect(screen.getByTestId("capture-morph-task").textContent).toContain(enUS.mobile.capture.morphTask);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);

    await screen.press(screen.getByTestId("capture-morph-article"));
    await screen.waitFor(() => screen.getByTestId("capture-morph-article").getAttribute("aria-selected") === "true");
    expect(screen.getByTestId("capture-morph-article").textContent).toContain(
      enUS.mobile.capture.morphArticle,
    );

    await screen.press(screen.getByTestId("capture-morph-outline"));
    await screen.waitFor(() => screen.getByTestId("capture-morph-outline").getAttribute("aria-selected") === "true");
    expect(screen.getByTestId("capture-morph-outline").textContent).toContain(
      enUS.mobile.capture.morphOutline,
    );
  });

  test("keeps cancel/submit controls and exposes media actions on the floating dock", async () => {
    let dismissed = false;
    let submitted = false;
    let photo = 0;
    let file = 0;
    let voice = 0;
    const screen = await renderMobileScreen(
      <CaptureChromeHarness
        onDismiss={() => {
          dismissed = true;
        }}
        onSubmit={() => {
          submitted = true;
        }}
        onPhoto={() => {
          photo += 1;
        }}
        onFile={() => {
          file += 1;
        }}
        onVoice={() => {
          voice += 1;
        }}
      />,
    );
    activeScreen = screen;

    expect(screen.getByTestId("capture-cancel-btn")).toBeTruthy();
    expect(screen.getByTestId("capture-submit-btn").getAttribute("aria-label")).toBe(
      enUS.mobile.capture.submitBtn,
    );
    expect(screen.getAllByTestId("capture-single-layer-dock")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-capsule")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-photo")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-file")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-voice")).toHaveLength(1);

    await screen.press(screen.getByTestId("capture-media-photo"));
    await screen.press(screen.getByTestId("capture-media-file"));
    await screen.press(screen.getByTestId("capture-media-voice"));
    expect(photo).toBe(1);
    expect(file).toBe(1);
    expect(voice).toBe(1);

    await screen.press(screen.getByTestId("capture-cancel-btn"));
    expect(dismissed).toBe(true);
    await screen.press(screen.getByTestId("capture-submit-btn"));
    expect(submitted).toBe(true);
  });

  test("clip URL mode keeps the compact space dock, hides formatting, and shows voice stop while recording", async () => {
    const screen = await renderMobileScreen(
      <CaptureChromeHarness target="clip" voiceRecording />,
    );
    activeScreen = screen;

    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(0);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-capsule")).toHaveLength(1);
    const voiceButton = screen.getByTestId("capture-media-voice");
    expect(voiceButton.getAttribute("aria-label")).toBe(enUS.mobile.capture.voiceStop);
    expect(voiceButton.getAttribute("aria-selected")).toBe("true");
  });

  test("submits in zh-CN with the localized save label", async () => {
    const screen = await renderMobileScreen(<CaptureChromeHarness />, { locale: "zh-CN" });
    activeScreen = screen;

    expect(screen.getByTestId("capture-submit-btn").getAttribute("aria-label")).toBe(
      "立即保存",
    );
    expect(screen.getByTestId("capture-morph-note").textContent).toContain("速记");
  });
});

describe("Capture composer card templates and mobile inputs", () => {
  test("applies template starters into the composer MobileInput and keeps the strip visible", async () => {
    const screen = await renderMobileScreen(<ComposerHarness />);
    activeScreen = screen;

    expect(screen.getAllByTestId("capture-composer-card")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-template-strip")).toHaveLength(1);
    for (const templateId of [
      "blank",
      "meeting",
      "dailyReview",
      "researchOutline",
      "taskList",
      "articleDraft",
    ] as const) {
      expect(screen.getAllByTestId(`capture-template-${templateId}`)).toHaveLength(1);
    }

    const contentInput = screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
    expect(contentInput.value).toBe("");
    await screen.press(screen.getByTestId("capture-template-meeting"));
    await screen.waitFor(() => contentInput.value.includes(enUS.mobile.capture.templateMeeting));
    expect(contentInput.value).toContain("## ");

    await screen.changeText(contentInput, "Existing draft");
    await screen.press(screen.getByTestId("capture-template-taskList"));
    await screen.waitFor(() => contentInput.value.includes("Existing draft"));
    expect(contentInput.value).toContain("- [ ] ");
  });

  test("clip URL mode swaps the body for the URL field and hides templates", async () => {
    const screen = await renderMobileScreen(
      <ComposerHarness initialTarget="clip" optionsExpanded />,
    );
    activeScreen = screen;

    expect(screen.queryByTestId("capture-content-input")).toBeNull();
    expect(screen.queryByTestId("capture-template-strip")).toBeNull();
    expect(screen.getAllByTestId("capture-url-input")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-tags-input")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-title-input")).toHaveLength(1);
  });

  test("Note + Daily exposes an options toggle that expands CaptureOptionsCard and edits tags", async () => {
    const screen = await renderMobileScreen(
      <ComposerHarness initialMode="note" initialTarget="daily" />,
    );
    activeScreen = screen;

    expect(screen.queryByTestId("capture-options-card")).toBeNull();
    const toggle = screen.getByTestId("capture-options-toggle");
    expect(toggle.getAttribute("aria-selected")).toBe("false");

    await screen.press(toggle);
    const tagsInput = (await screen.waitFor(() =>
      screen.queryByTestId("capture-tags-input"),
    )) as HTMLInputElement;
    expect(screen.getByTestId("capture-options-card")).toBeTruthy();
    expect(screen.getByTestId("capture-options-toggle").getAttribute("aria-selected")).toBe("true");

    await screen.changeText(tagsInput, "daily, focus");
    expect((screen.getByTestId("capture-tags-input") as HTMLInputElement).value).toBe(
      "daily, focus",
    );

    await screen.press(screen.getByTestId("capture-options-toggle"));
    await screen.waitFor(() => screen.queryByTestId("capture-options-card") === null);

    await screen.press(screen.getByTestId("capture-options-toggle"));
    await screen.waitFor(() => screen.queryByTestId("capture-tags-input"));
    expect((screen.getByTestId("capture-tags-input") as HTMLInputElement).value).toBe(
      "daily, focus",
    );
  });

  test("voice recording and media busy states surface localized status text", async () => {
    const screen = await renderMobileScreen(
      <ComposerHarness isVoiceRecording mediaBusyAction={null} />,
    );
    activeScreen = screen;

    expect(screen.getByTestId("capture-media-status").textContent).toContain(
      enUS.mobile.capture.voiceRecording,
    );
    await screen.unmount();
    activeScreen = null;

    const importingScreen = await renderMobileScreen(
      <ComposerHarness mediaBusyAction="file" />,
    );
    activeScreen = importingScreen;

    expect(importingScreen.getByTestId("capture-media-status").textContent).toContain(
      enUS.mobile.capture.mediaImporting,
    );
  });

  test("surfaces localized merge-notes voice status and queued banner when draft text coexists in en-US and zh-CN", async () => {
    const recScreen = await renderMobileScreen(
      <ComposerHarness initialContent="- Point A" isVoiceRecording mediaBusyAction={null} />,
    );
    activeScreen = recScreen;
    expect(recScreen.getByTestId("capture-media-status").textContent).toContain(
      enUS.mobile.capture.voiceRecordingMerge,
    );
    await recScreen.unmount();
    activeScreen = null;

    const queuedZhScreen = await renderMobileScreen(
      <ComposerHarness initialContent="- 要点 A" hasQueuedVoice mediaBusyAction={null} />,
      { locale: "zh-CN" },
    );
    activeScreen = queuedZhScreen;
    expect(queuedZhScreen.getByTestId("capture-voice-queued-banner").textContent).toContain(
      "联网后将自动融合提交",
    );
  });

  test("C-P1-11: clip URL mode with supportsClipUrl=false renders local_only notice and Connect CTA", async () => {
    let connectClicks = 0;
    const screen = await renderMobileScreen(
      <ComposerHarness
        initialMode="note"
        initialTarget="clip"
        supportsClipUrl={false}
        onOpenConnect={() => {
          connectClicks += 1;
        }}
      />,
    );
    activeScreen = screen;

    const notice = screen.getByTestId("capture-clip-local-only-notice");
    expect(notice.textContent).toContain(enUS.mobile.localVault.capWebClipIngest);
    const cta = screen.getByTestId("capture-clip-connect-cta");
    expect(cta.textContent).toContain(enUS.mobile.localVault.connectAction);
    await screen.press(cta);
    expect(connectClicks).toBe(1);
  });

  test("R1-P2: omits supportsClipUrl in offline local_only mode and avoids duplicate offline banner", async () => {
    const screen = await renderMobileScreen(
      <ComposerHarness initialMode="note" initialTarget="clip" isOnline={false} />,
      { connected: false, isOnline: false, locale: "en-US" },
    );
    activeScreen = screen;
    act(() => {
      useAppStore.setState({ sessionMode: "local_only", isOnline: false });
    });

    const notice = await screen.waitFor(() => screen.queryByTestId("capture-clip-local-only-notice"));
    expect(notice.textContent).toContain(enUS.mobile.localVault.capWebClipIngest);
    expect(screen.container.textContent ?? "").not.toContain(enUS.mobile.capture.offlineBadge);
  });
});
