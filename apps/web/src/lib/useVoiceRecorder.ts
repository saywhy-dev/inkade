import { AUDIO_LANGUAGE_HINTS, type AudioLanguageHint } from "@inkade/core";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const IDB_NAME = "inkade-voice-recovery-v1";
const IDB_STORE = "recordings";
const RECOVERY_KEY = "active-session";

interface StoredRecoveryRecord {
  readonly chunks: Blob[];
  readonly mimeType: string;
  readonly updatedAt: number;
}

function openRecoveryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function withRecoveryStore<T>(
  mode: IDBTransactionMode,
  fallback: T,
  execute: (
    store: IDBObjectStore,
    tx: IDBTransaction,
    finish: (value: T) => void,
  ) => void,
): Promise<T> {
  const db = await openRecoveryDb();
  if (!db) return fallback;
  try {
    return await new Promise<T>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, mode);
        const store = tx.objectStore(IDB_STORE);
        execute(store, tx, resolve);
      } catch {
        resolve(fallback);
      }
    });
  } finally {
    db.close();
  }
}

async function saveRecoveryChunks(chunks: Blob[], mimeType: string): Promise<void> {
  await withRecoveryStore<void>("readwrite", undefined, (store, tx, finish) => {
    store.put(
      { chunks, mimeType, updatedAt: Date.now() } satisfies StoredRecoveryRecord,
      RECOVERY_KEY,
    );
    tx.oncomplete = () => finish(undefined);
    tx.onerror = () => finish(undefined);
  });
}

async function loadRecoveryRecord(): Promise<StoredRecoveryRecord | null> {
  const record = await withRecoveryStore<StoredRecoveryRecord | null>(
    "readonly",
    null,
    (store, _tx, finish) => {
      const req = store.get(RECOVERY_KEY);
      req.onsuccess = () => finish((req.result as StoredRecoveryRecord | undefined) ?? null);
      req.onerror = () => finish(null);
    },
  );
  return record && record.chunks.length > 0 ? record : null;
}

async function clearRecoveryRecord(): Promise<void> {
  await withRecoveryStore<void>("readwrite", undefined, (store, tx, finish) => {
    store.delete(RECOVERY_KEY);
    tx.oncomplete = () => finish(undefined);
    tx.onerror = () => finish(undefined);
  });
}

export type VoiceRecorderStatus = "idle" | "starting" | "recording" | "paused" | "unsupported" | "denied";

export interface UseVoiceRecorderResult {
  readonly status: VoiceRecorderStatus;
  readonly starting: boolean;
  readonly elapsedSec: number;
  readonly audioLevel: number;
  readonly languageHint: AudioLanguageHint;
  readonly setLanguageHint: (hint: AudioLanguageHint) => void;
  readonly recoverableBlob: Blob | null;
  readonly startRecording: () => Promise<boolean>;
  readonly togglePause: () => void;
  readonly stopRecording: () => Promise<Blob | null>;
  readonly cancelRecording: () => void;
  readonly consumeRecoverableBlob: () => Promise<Blob | null>;
  readonly discardRecovery: () => Promise<void>;
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === "undefined") return "audio/webm";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "audio/webm";
}

interface VoiceRecorderRefs {
  readonly mediaRecorder: RefObject<MediaRecorder | null>;
  readonly stream: RefObject<MediaStream | null>;
  readonly audioCtx: RefObject<AudioContext | null>;
  readonly chunks: RefObject<Blob[]>;
  readonly mime: RefObject<string>;
  readonly raf: RefObject<number | null>;
  readonly timer: RefObject<number | null>;
}

function startAudioLevelMeter(
  stream: MediaStream,
  refs: VoiceRecorderRefs,
  onLevel: (level: number) => void,
): void {
  if (typeof AudioContext === "undefined") return;
  try {
    const ctx = new AudioContext();
    refs.audioCtx.current = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const sampleLevel = () => {
      if (!refs.audioCtx.current) return;
      analyser.getByteTimeDomainData(data);
      let sumSquares = 0;
      for (let i = 0; i < data.length; i++) {
        const v = ((data[i] ?? 128) - 128) / 128;
        sumSquares += v * v;
      }
      const rms = Math.sqrt(sumSquares / Math.max(1, data.length));
      onLevel(Math.min(1, rms * 4.5));
      refs.raf.current = window.requestAnimationFrame(sampleLevel);
    };
    refs.raf.current = window.requestAnimationFrame(sampleLevel);
  } catch {
    // Audio level meter is purely decorative; ignore Web Audio failures
  }
}

function releaseRecorderHardware(
  refs: VoiceRecorderRefs,
  onResetLevel: () => void,
): void {
  if (refs.raf.current !== null) {
    window.cancelAnimationFrame(refs.raf.current);
    refs.raf.current = null;
  }
  if (refs.timer.current !== null) {
    window.clearInterval(refs.timer.current);
    refs.timer.current = null;
  }
  stopRefStream(refs);
  if (refs.audioCtx.current) {
    void refs.audioCtx.current.close().catch(() => {
      /* best-effort AudioContext close */
    });
    refs.audioCtx.current = null;
  }
  onResetLevel();
}

function stopRefStream(refs: VoiceRecorderRefs): void {
  refs.stream.current?.getTracks().forEach((track) => track.stop());
  refs.stream.current = null;
}

async function openMediaRecordingSession(
  refs: VoiceRecorderRefs,
  callbacks: {
    readonly onLevel: (level: number) => void;
    readonly onTick: () => void;
  },
): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  // Defensive: never orphan a previously acquired stream when a new session replaces it.
  stopRefStream(refs);
  refs.stream.current = stream;
  const mimeType = pickSupportedAudioMime();
  refs.mime.current = mimeType;
  refs.chunks.current = [];

  const recorder = new MediaRecorder(stream, { mimeType });
  refs.mediaRecorder.current = recorder;
  recorder.ondataavailable = (evt) => {
    if (evt.data && evt.data.size > 0) {
      refs.chunks.current.push(evt.data);
      void saveRecoveryChunks([...refs.chunks.current], refs.mime.current);
    }
  };

  startAudioLevelMeter(stream, refs, callbacks.onLevel);
  // Request data chunk every 5 seconds for IndexedDB crash-recovery safety
  recorder.start(5000);
  refs.timer.current = window.setInterval(callbacks.onTick, 1000);
}

function stopActiveMediaRecorder(
  refs: VoiceRecorderRefs,
): Promise<Blob | null> {
  const rec = refs.mediaRecorder.current;
  if (!rec || rec.state === "inactive") return Promise.resolve(null);
  return new Promise<Blob | null>((resolve) => {
    rec.onstop = () =>
      resolve(
        refs.chunks.current.length > 0
          ? new Blob(refs.chunks.current, { type: refs.mime.current || "audio/webm" })
          : null,
      );
    rec.stop();
  });
}

function useVoiceRecorderRefs(): {
  readonly mediaRecorderRef: RefObject<MediaRecorder | null>;
  readonly chunksRef: RefObject<Blob[]>;
  readonly timerRef: RefObject<number | null>;
  readonly refs: RefObject<VoiceRecorderRefs>;
} {
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef("audio/webm");
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const refs = useRef<VoiceRecorderRefs>({
    mediaRecorder: mediaRecorderRef, stream: streamRef, audioCtx: audioCtxRef,
    chunks: chunksRef, mime: mimeRef, raf: rafRef, timer: timerRef,
  });
  return { mediaRecorderRef, chunksRef, timerRef, refs };
}

/** Surfaces an unsaved recording left behind by a crashed tab (IndexedDB crash recovery). */
function useRecoveryRecordProbe(setRecoverableBlob: (blob: Blob) => void): void {
  useEffect(() => {
    let active = true;
    void loadRecoveryRecord()
      .then((rec) => {
        if (!active || !rec) return;
        setRecoverableBlob(new Blob(rec.chunks, { type: rec.mimeType || "audio/webm" }));
      })
      .catch(() => {
        // intentional-fallback: crash recovery is best-effort; a failed probe must not block capture.
      });
    return () => { active = false; };
  }, [setRecoverableBlob]);
}

export function useVoiceRecorder(defaultLanguageHint: AudioLanguageHint = AUDIO_LANGUAGE_HINTS.byKey.Auto): UseVoiceRecorderResult {
  const [status, setStatus] = useState<VoiceRecorderStatus>("idle");
  const [starting, setStarting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const startingRef = useRef(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [languageHint, setLanguageHint] = useState<AudioLanguageHint>(defaultLanguageHint);
  const [recoverableBlob, setRecoverableBlob] = useState<Blob | null>(null);
  const { mediaRecorderRef, chunksRef, timerRef, refs } = useVoiceRecorderRefs();
  useRecoveryRecordProbe(setRecoverableBlob);

  const cleanupHardware = useCallback(
    () => releaseRecorderHardware(refs.current, () => setAudioLevel(0)),
    [refs],
  );
  useEffect(() => cleanupHardware, [cleanupHardware]);

  const startRecording = useCallback(async (): Promise<boolean> => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setStatus("unsupported");
      return false;
    }
    // Re-entrancy guard: a second click while getUserMedia is still pending would overwrite the
    // stream/recorder refs, orphan the first microphone stream (privacy leak) and interleave two
    // recorders into the same chunk array (corrupted audio).
    const existing = mediaRecorderRef.current;
    if (startingRef.current || (existing && existing.state !== "inactive")) return false;
    startingRef.current = true;
    setStarting(true);
    setStatus("starting");
    try {
      setElapsedSec(0);
      await openMediaRecordingSession(refs.current, {
        onLevel: setAudioLevel,
        onTick: () => setElapsedSec((prev) => prev + 1),
      });
      setStatus("recording");
      return true;
    } catch {
      cleanupHardware();
      setStatus("denied");
      return false;
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [cleanupHardware, mediaRecorderRef, refs]);

  const togglePause = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === "recording") {
      rec.pause();
      if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null; }
      setStatus("paused");
    } else if (rec.state === "paused") {
      rec.resume();
      timerRef.current = window.setInterval(() => setElapsedSec((prev) => prev + 1), 1000);
      setStatus("recording");
    }
  }, [mediaRecorderRef, timerRef]);

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    const wasActive = Boolean(
      mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive",
    );
    const blob = await stopActiveMediaRecorder(refs.current);
    mediaRecorderRef.current = null;
    cleanupHardware();
    setStatus("idle");
    if (wasActive) {
      await clearRecoveryRecord();
      setRecoverableBlob(null);
    }
    return blob;
  }, [cleanupHardware, mediaRecorderRef, refs]);

  const cancelRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") { rec.onstop = null; rec.stop(); }
    mediaRecorderRef.current = null;
    chunksRef.current = [];
    cleanupHardware();
    setStatus("idle");
    setElapsedSec(0);
    void clearRecoveryRecord();
    setRecoverableBlob(null);
  }, [chunksRef, cleanupHardware, mediaRecorderRef]);

  const consumeRecoverableBlob = useCallback(async (): Promise<Blob | null> => {
    const blob = recoverableBlob;
    await clearRecoveryRecord();
    setRecoverableBlob(null);
    return blob;
  }, [recoverableBlob]);

  const discardRecovery = useCallback(async (): Promise<void> => {
    await clearRecoveryRecord();
    setRecoverableBlob(null);
  }, []);

  return {
    status, starting, elapsedSec, audioLevel, languageHint, setLanguageHint, recoverableBlob,
    startRecording, togglePause, stopRecording, cancelRecording, consumeRecoverableBlob, discardRecovery,
  };
}
