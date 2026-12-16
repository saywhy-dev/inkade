import { streamText, type LanguageModel } from "ai";
import type { FetchFn } from "./ssrf-fetch.ts";
import {
  extractUpstreamErrorMessage,
  isStreamEndedWithoutFinishReason,
} from "../services/ai-provider-factory.ts";

export type AiTextStreamOutcome =
  | { readonly type: "delta"; readonly text: string }
  | { readonly type: "done"; readonly fullText: string }
  | { readonly type: "aborted" }
  | {
      readonly type: "error";
      readonly message: string;
      readonly code: "UPSTREAM_ERROR" | "UPSTREAM_FETCH_ERROR";
    };

const DEFAULT_AI_STREAM_GENERATION_TIMEOUT_MS = 90_000;

/** Tracks a clean OpenAI `[DONE]` sentinel or Anthropic `message_stop` on the raw SSE body. */
export interface AiSseTerminalTracker {
  readonly sawDone: () => boolean;
  readonly wrapFetch: (fetchFn: FetchFn) => FetchFn;
}

export function createAiSseTerminalTracker(): AiSseTerminalTracker {
  let doneSeen = false;
  const decoder = new TextDecoder();
  let carry = "";

  const scan = (chunk: Uint8Array, final = false): void => {
    const text = decoder.decode(chunk, { stream: !final });
    const lines = `${carry}${text}${final ? decoder.decode() : ""}`.split("\n");
    carry = final ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      const trimmed = line.trimEnd();
      if (/^data:\s*\[DONE\]\s*$/.test(trimmed) || /^event:\s*message_stop\s*$/.test(trimmed)) {
        doneSeen = true;
      }
    }
  };

  return {
    sawDone: () => doneSeen,
    wrapFetch: (fetchFn) => async (input, init) => {
      const response = await fetchFn(input, init);
      const contentType = response.headers.get("content-type") ?? "";
      if (!response.body || !contentType.toLowerCase().includes("event-stream")) {
        return response;
      }
      const reader = response.body.getReader();
      const scanner = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          scan(chunk);
          controller.enqueue(chunk);
        },
        flush() {
          scan(new Uint8Array(0), true);
        },
      });
      const writer = scanner.writable.getWriter();
      let aborted = false;
      const signal = init?.signal;
      const cancelUpstream = (reason?: unknown): void => {
        if (aborted) return;
        aborted = true;
        void reader.cancel(reason).catch(() => {
          // The source may already be errored by the transport's own abort listener.
        });
        void writer.abort(reason).catch(() => {
          // The consumer may already have abandoned the writable side.
        });
      };
      if (signal?.aborted) cancelUpstream(signal.reason);
      else signal?.addEventListener("abort", () => cancelUpstream(signal.reason), { once: true });
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (aborted) return;
            await writer.write(value);
          }
          if (!aborted) {
            scan(new Uint8Array(0), true);
            await writer.close();
          }
        } catch {
          // The AI SDK owns the consumer side; a cancelled reader is expected on abort.
          cancelUpstream();
        }
      })();
      return new Response(scanner.readable, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    },
  };
}

function resolveGenerationTimeoutMs(override: number | undefined): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const raw = process.env.INKADE_AI_STREAM_GENERATION_TIMEOUT_MS;
  const parsed = Number(raw ?? "");
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_AI_STREAM_GENERATION_TIMEOUT_MS;
  }
  return Math.floor(parsed);
}

function timeoutMessage(timeoutMs: number): string {
  return `AI generation timed out after ${timeoutMs}ms`;
}

/**
 * Shared Vercel AI SDK `streamText` consumer handling partial finish-reason termination, abort
 * propagation, generation timeouts, and clean-vs-truncated SSE termination across Ask and AI
 * Rewrite endpoints.
 */
export async function* streamAiModelText(params: {
  readonly model: LanguageModel;
  readonly system: string;
  readonly prompt: string;
  readonly temperature: number;
  readonly signal?: AbortSignal | undefined;
  readonly generationTimeoutMs?: number | undefined;
  readonly sseTerminalTracker?: AiSseTerminalTracker | undefined;
  readonly fallbackStreamErrorMessage?: string | undefined;
  readonly fallbackFetchErrorMessage?: string | undefined;
  /** Workspace credentials passed so exact keys are scrubbed even if an upstream echoes them. */
  readonly knownSecrets?: readonly string[] | undefined;
}): AsyncGenerator<AiTextStreamOutcome, void, void> {
  const { signal } = params;
  const timeoutMs = resolveGenerationTimeoutMs(params.generationTimeoutMs);
  const generationTimeout = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal
    ? AbortSignal.any([signal, generationTimeout])
    : generationTimeout;
  try {
    const result = streamText({
      model: params.model,
      system: params.system,
      prompt: params.prompt,
      temperature: params.temperature,
      maxRetries: 0,
      abortSignal: combinedSignal,
      // The AI SDK defaults to console.error(error), which would print upstream responseBody
      // holding reflected credentials. Our error parts below are redacted before surfacing.
      onError: () => {
        // intentional-noop: sanitized errors are yielded to the caller instead.
      },
    });

    let fullText = "";
    for await (const part of result.stream) {
      if (part.type === "abort") {
        if (generationTimeout.aborted && !signal?.aborted) {
          yield {
            type: "error",
            message: timeoutMessage(timeoutMs),
            code: "UPSTREAM_ERROR",
          };
        } else {
          yield { type: "aborted" };
        }
        return;
      }
      if (signal?.aborted) {
        yield { type: "aborted" };
        return;
      }
      if (generationTimeout.aborted) {
        yield {
          type: "error",
          message: timeoutMessage(timeoutMs),
          code: "UPSTREAM_ERROR",
        };
        return;
      }
      if (part.type === "text-delta") {
        fullText += part.text;
        yield { type: "delta", text: part.text };
      } else if (part.type === "error") {
        const cleanDoneWithoutFinishReason =
          fullText.length > 0 &&
          isStreamEndedWithoutFinishReason(part.error) &&
          params.sseTerminalTracker?.sawDone() === true;
        if (cleanDoneWithoutFinishReason) break;
        const message = extractUpstreamErrorMessage(
          part.error,
          params.fallbackStreamErrorMessage,
          params.knownSecrets,
        );
        yield { type: "error", message, code: "UPSTREAM_ERROR" };
        return;
      }
    }

    if (generationTimeout.aborted && !signal?.aborted) {
      yield {
        type: "error",
        message: timeoutMessage(timeoutMs),
        code: "UPSTREAM_ERROR",
      };
      return;
    }
    yield { type: "done", fullText };
  } catch (err) {
    if (signal?.aborted) {
      yield { type: "aborted" };
      return;
    }
    if (generationTimeout.aborted) {
      yield {
        type: "error",
        message: timeoutMessage(timeoutMs),
        code: "UPSTREAM_ERROR",
      };
      return;
    }
    const message = extractUpstreamErrorMessage(
      err,
      params.fallbackFetchErrorMessage,
      params.knownSecrets,
    );
    yield { type: "error", message, code: "UPSTREAM_FETCH_ERROR" };
  }
}
