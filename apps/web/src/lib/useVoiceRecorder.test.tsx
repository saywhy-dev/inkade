import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { useVoiceRecorder, type UseVoiceRecorderResult } from "./useVoiceRecorder.ts";

interface FakeTrack {
  readonly kind: "audio";
  stop(): void;
}

function createFakeStream(): {
  stream: MediaStream;
  tracks: FakeTrack[];
  stopTrack: ReturnType<typeof mock>;
} {
  const stopTrack = mock();
  const tracks: FakeTrack[] = [{ kind: "audio", stop: stopTrack }];
  return {
    stream: { getTracks: () => tracks } as unknown as MediaStream,
    tracks,
    stopTrack,
  };
}

interface FakeMediaRecorderInstance {
  readonly state: "inactive" | "recording" | "paused";
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
}

function defineMediaRecorder(created: FakeMediaRecorderInstance[]): void {
  class FakeMediaRecorder {
    static isTypeSupported(): boolean {
      return true;
    }
    state: "inactive" | "recording" | "paused" = "inactive";
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(readonly stream: MediaStream) {
      created.push(this);
    }
    start(): void {
      this.state = "recording";
    }
    pause(): void {
      this.state = "paused";
    }
    resume(): void {
      this.state = "recording";
    }
    stop(): void {
      this.state = "inactive";
      this.onstop?.();
    }
  }
  Object.defineProperty(globalThis, "MediaRecorder", {
    configurable: true,
    writable: true,
    value: FakeMediaRecorder,
  });
}

describe("useVoiceRecorder re-entrancy", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
    // Leave no own `MediaRecorder` behind for the next suite in this process.
    Reflect.deleteProperty(globalThis, "MediaRecorder");
  });

  test("a second start while the microphone prompt is pending is ignored and never leaks a stream", async () => {
    const created: FakeMediaRecorderInstance[] = [];
    defineMediaRecorder(created);
    const pendingResolvers: Array<(stream: MediaStream) => void> = [];
    const getUserMedia = mock(
      () =>
        new Promise<MediaStream>((resolve) => {
          pendingResolvers.push(resolve);
        }),
    );
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });

    const recorderRef: { current: UseVoiceRecorderResult | null } = { current: null };
    function Probe(): null {
      recorderRef.current = useVoiceRecorder("auto");
      return null;
    }
    const rendered = await renderWithApp(<Probe />);

    let firstStart: Promise<boolean> | null = null;
    let secondStart: Promise<boolean> | null = null;
    await act(async () => {
      firstStart = recorderRef.current!.startRecording();
      await Promise.resolve();
    });
    await act(async () => {
      secondStart = recorderRef.current!.startRecording();
      await Promise.resolve();
    });

    // The double-click (or click while the permission prompt is open) must not open a second stream.
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(await secondStart!).toBe(false);
    expect(recorderRef.current!.starting).toBe(true);

    const { stream, stopTrack } = createFakeStream();
    await act(async () => {
      pendingResolvers[0]?.(stream);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(await firstStart!).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]!.state).toBe("recording");
    expect(recorderRef.current!.status).toBe("recording");
    expect(recorderRef.current!.starting).toBe(false);

    let blob: Blob | null = null;
    await act(async () => {
      blob = await recorderRef.current!.stopRecording();
    });
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(recorderRef.current!.status).toBe("idle");
    expect(blob).toBeNull();

    await rendered.unmount();
  });

  test("a start while already recording is a no-op instead of replacing the live recorder", async () => {
    const created: FakeMediaRecorderInstance[] = [];
    defineMediaRecorder(created);
    const getUserMedia = mock(() => Promise.resolve(createFakeStream().stream));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });

    const recorderRef: { current: UseVoiceRecorderResult | null } = { current: null };
    function Probe(): null {
      recorderRef.current = useVoiceRecorder("auto");
      return null;
    }
    const rendered = await renderWithApp(<Probe />);

    await act(async () => {
      await recorderRef.current!.startRecording();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    let restarted = true;
    await act(async () => {
      restarted = await recorderRef.current!.startRecording();
    });

    expect(restarted).toBe(false);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);

    await act(async () => {
      recorderRef.current!.cancelRecording();
      await Promise.resolve();
    });
    await rendered.unmount();
  });
});
