import type { AudioLanguageHint } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";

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

export type VoiceRecorderStatus = "idle" | "recording" | "paused" | "unsupported" | "denied";

export interface UseVoiceRecorderResult {
  readonly status: VoiceRecorderStatus;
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

export function useVoiceRecorder(defaultLanguageHint: AudioLanguageHint = "auto"): UseVoiceRecorderResult {
  const [status, setStatus] = useState<VoiceRecorderStatus>("idle");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [languageHint, setLanguageHint] = useState<AudioLanguageHint>(defaultLanguageHint);
  const [recoverableBlob, setRecoverableBlob] = useState<Blob | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef("audio/webm");
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    void loadRecoveryRecord()
      .then((rec) => {
        if (!active || !rec) return;
        setRecoverableBlob(new Blob(rec.chunks, { type: rec.mimeType || "audio/webm" }));
      })
      .catch(() => { /* audio recorder teardown */ });
    return () => {
      active = false;
    };
  }, []);

  const cleanupHardware = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => { /* best-effort AudioContext close */ });
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  }, []);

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

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickSupportedAudioMime();
      mimeRef.current = mimeType;
      chunksRef.current = [];

      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) {
          chunksRef.current.push(evt.data);
          void saveRecoveryChunks([...chunksRef.current], mimeRef.current);
        }
      };

      // Live audio level via Web Audio API AnalyserNode
      if (typeof AudioContext !== "undefined") {
        try {
          const ctx = new AudioContext();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const sampleLevel = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteTimeDomainData(data);
            let sumSquares = 0;
            for (let i = 0; i < data.length; i++) {
              const v = ((data[i] ?? 128) - 128) / 128;
              sumSquares += v * v;
            }
            const rms = Math.sqrt(sumSquares / Math.max(1, data.length));
            setAudioLevel(Math.min(1, rms * 4.5));
            rafRef.current = window.requestAnimationFrame(sampleLevel);
          };
          rafRef.current = window.requestAnimationFrame(sampleLevel);
        } catch {
          // Audio level meter is purely decorative; ignore Web Audio failures
        }
      }

      // Request data chunk every 5 seconds for IndexedDB crash-recovery safety
      recorder.start(5000);
      setElapsedSec(0);
      setStatus("recording");
      timerRef.current = window.setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
      return true;
    } catch {
      cleanupHardware();
      setStatus("denied");
      return false;
    }
  }, [cleanupHardware]);

  const togglePause = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === "recording") {
      rec.pause();
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setStatus("paused");
    } else if (rec.state === "paused") {
      rec.resume();
      timerRef.current = window.setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
      setStatus("recording");
    }
  }, []);

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state === "inactive") {
      cleanupHardware();
      setStatus("idle");
      return null;
    }
    const blob = await new Promise<Blob | null>((resolve) => {
      rec.onstop = () => {
        const out =
          chunksRef.current.length > 0
            ? new Blob(chunksRef.current, { type: mimeRef.current || "audio/webm" })
            : null;
        resolve(out);
      };
      rec.stop();
    });
    mediaRecorderRef.current = null;
    cleanupHardware();
    setStatus("idle");
    await clearRecoveryRecord();
    setRecoverableBlob(null);
    return blob;
  }, [cleanupHardware]);

  const cancelRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.onstop = null;
      rec.stop();
    }
    mediaRecorderRef.current = null;
    chunksRef.current = [];
    cleanupHardware();
    setStatus("idle");
    setElapsedSec(0);
    void clearRecoveryRecord();
    setRecoverableBlob(null);
  }, [cleanupHardware]);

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
    status,
    elapsedSec,
    audioLevel,
    languageHint,
    setLanguageHint,
    recoverableBlob,
    startRecording,
    togglePause,
    stopRecording,
    cancelRecording,
    consumeRecoverableBlob,
    discardRecovery,
  };
}
