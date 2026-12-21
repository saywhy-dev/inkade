import {
  AI_PROVIDER_PRESETS,
  AUDIO_LANGUAGE_HINTS,
  AUDIO_TRANSCRIBE_MODES,
  InkadeError,
  isPlainRecord,
  type AudioTranscribeMode,
} from "@inkade/core";
import { createPinnedFetchForTransport, readBytesWithLimit } from "../../lib/ssrf-fetch.ts";
import type { Principal } from "../../types.ts";
import {
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "../ai-provider-factory.ts";
import {
  AUDIO_TRANSCRIPTION_TIMEOUT_MS,
  MAX_AUDIO_RESPONSE_BYTES,
  type IngestServiceRuntimeDeps,
  type TranscribeAudioInput,
} from "./types.ts";

export function extractSuggestedActionItems(transcript: string): readonly string[] {
  const candidates = transcript
    .split(/[\r\n。！？.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && s.length <= 160);
  const cueRegex =
    /(todo|action item|follow[- ]?up|next step|need to|should|待办|行动项|下一步|需要|记得|下周|明天|负责|安排)/i;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const sentence of candidates) {
    if (!cueRegex.test(sentence)) continue;
    const key = sentence.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sentence);
    if (out.length >= 6) break;
  }
  return out;
}

export function buildTransparentVoiceMarkdown(options: {
  readonly mode: AudioTranscribeMode;
  readonly userNotesMarkdown: string;
  readonly transcript: string;
  readonly audioLinkMd: string;
  readonly mergedNotesMarkdown?: string | undefined;
  readonly isZh: boolean;
}): string {
  const toggleTitle = options.isZh ? "原始录音与逐字稿" : "Original Audio & Transcript";
  const foldedTranscript = [
    "<details>",
    `<summary>${toggleTitle}</summary>`,
    "",
    options.audioLinkMd,
    "",
    options.transcript,
    "</details>",
  ].join("\n");

  if (options.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes) {
    const userSkeleton = options.userNotesMarkdown.trim();
    if (options.mergedNotesMarkdown?.trim()) {
      return `${options.mergedNotesMarkdown.trim()}\n\n${foldedTranscript}`;
    }
    const supplementHeading = options.isZh ? "### 录音补充摘录" : "### Voice Supplement";
    if (userSkeleton) {
      return `${userSkeleton}\n\n${supplementHeading}\n\n${options.transcript}\n\n${foldedTranscript}`;
    }
    return `${options.transcript}\n\n${foldedTranscript}`;
  }

  return `${options.transcript}\n\n${foldedTranscript}`;
}

export async function requestWhisperTranscript(params: {
  readonly deps: IngestServiceRuntimeDeps;
  readonly principal: Principal;
  readonly cleanFilename: string;
  readonly input: TranscribeAudioInput;
  readonly resolvedLanguage?: string | undefined;
}): Promise<{
  readonly transcript: string;
  readonly detectedLanguage: unknown;
  readonly duration: unknown;
  readonly aiEnabled: boolean;
}> {
  const { deps, principal, cleanFilename, input, resolvedLanguage } = params;
  const settings = await deps.kernel.workspaceAuth.getAiSettingsSecret(principal.workspaceId);
  // The gateway address is server-owned config only: a client-supplied endpoint would let
  // any writer reach internal hosts and carry the workspace API key along with it.
  const baseUrl = settings.baseUrl.trim();
  if (!baseUrl) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "No Whisper transcription endpoint configured. Set AI baseUrl in Settings.",
    );
  }
  const rawEndpoint = `${baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}/audio/transcriptions`;
  const safeEndpoint = await validateAiEndpointUrl(rawEndpoint, {
    allowPrivateLoopback: settings.provider === AI_PROVIDER_PRESETS.byKey.Ollama,
    resolveDns: deps.transport.resolveDns,
    allowLocalForTest: deps.transport.allowLocalForTest,
  });

  const formData = new FormData();
  const audioCopy = new Uint8Array(input.bytes.byteLength);
  audioCopy.set(input.bytes);
  formData.append(
    "file",
    new Blob([audioCopy], { type: input.mimeType || "audio/webm" }),
    cleanFilename,
  );
  formData.append("model", input.transcriptionModel?.trim() || "whisper-1");
  if (resolvedLanguage) formData.append("language", resolvedLanguage);
  if (input.languageHint === AUDIO_LANGUAGE_HINTS.byKey.ZhEn) {
    formData.append("prompt", "中英文混合记录，请保留专有名词与英文术语原文。");
  }

  const headers: Record<string, string> = {};
  if (settings.apiKey.trim()) {
    headers["authorization"] = `Bearer ${settings.apiKey.trim()}`;
  }

  const pinnedFetch = createPinnedFetchForTransport(deps.transport, {
    allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(safeEndpoint),
    rejectRedirects: true,
  });
  const response = await pinnedFetch(safeEndpoint, {
    method: "POST",
    headers,
    body: formData,
    signal: AbortSignal.timeout(AUDIO_TRANSCRIPTION_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) {
    // Never surface upstream (possibly internal) response bodies to the client.
    await response.body?.cancel().catch(() => { /* best-effort response drain after failed upstream call */ });
    console.warn(
      JSON.stringify({
        event: "ingest.audio.transcription_gateway_error",
        workspaceId: principal.workspaceId,
        status: response.status,
      }),
    );
    throw new InkadeError("INTERNAL_ERROR", `Transcription gateway returned HTTP ${response.status}`);
  }

  let json: { text?: unknown; language?: unknown; duration?: unknown } = {};
  try {
    const bodyBytes = await readBytesWithLimit(response, MAX_AUDIO_RESPONSE_BYTES);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bodyBytes));
    json = isPlainRecord(parsed)
      ? {
          text: parsed.text,
          language: parsed.language,
          duration: parsed.duration,
        }
      : {};
  } catch (err) {
    console.warn(
      "Voice transcription JSON parse failed:",
      err instanceof Error ? err.message : String(err),
    );
    json = {};
  }
  const transcript = typeof json.text === "string" ? json.text.trim() : "";
  if (!transcript) {
    throw new InkadeError("VALIDATION_ERROR", "Transcription response did not include text");
  }
  return {
    transcript,
    detectedLanguage: json.language,
    duration: json.duration,
    aiEnabled: settings.enabled,
  };
}
