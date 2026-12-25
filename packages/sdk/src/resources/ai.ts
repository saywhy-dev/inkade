import type {
  AgentStepItem,
  AiRewriteStreamEvent,
  AiRewriteStreamInput,
  AiSettingsRecord,
  AskCitation,
  AskRequestInput,
  AskStreamEvent,
  TestEmbeddingInput,
  TestEmbeddingResult,
  UpdateAiSettingsInput,
} from "@inkade/core";
import {
  GET_AI_SETTINGS_ENDPOINT,
  POST_AI_TEST_EMBEDDING_ENDPOINT,
  PUT_AI_SETTINGS_ENDPOINT,
} from "@inkade/core/contracts";
import { ignoreExpectedError, isPlainRecord } from "@inkade/core/pure";
import { createParser } from "eventsource-parser";
import { createAbortError, createTimeoutError, InkadeApiError, isTimeoutError } from "../errors.ts";
import {
  composeSignalWithDeadline,
  DEFAULT_REQUEST_TIMEOUT_MS,
  type ComposedDeadlineSignal,
  type InkadeHttpTransport,
} from "../http-transport.ts";

export interface AiRewriteStreamOptions {
  readonly onDelta?: ((chunk: string, accumulated: string) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface AskStreamMetaEvent {
  readonly retrievalCount: number;
  readonly provider: string;
  readonly model: string;
  readonly fallbackMode: boolean;
  readonly citations: readonly AskCitation[];
}

export interface AskStreamOptions {
  readonly onStage?: ((step: AgentStepItem) => void) | undefined;
  readonly onMeta?: ((meta: AskStreamMetaEvent) => void) | undefined;
  readonly onDelta?: ((chunk: string, accumulated: string) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface AskStreamResult {
  readonly fullText: string;
  readonly citations: readonly AskCitation[];
  readonly fallbackMode: boolean;
  readonly provider: string;
  readonly model: string;
  readonly retrievalCount: number;
}

export interface AiResource {
  getSettings(): Promise<AiSettingsRecord>;
  updateSettings(input: UpdateAiSettingsInput): Promise<AiSettingsRecord>;
  testEmbedding(input?: TestEmbeddingInput): Promise<TestEmbeddingResult>;
  rewriteStream(input: AiRewriteStreamInput, options?: AiRewriteStreamOptions): Promise<string>;
  askStream(input: AskRequestInput, options?: AskStreamOptions): Promise<AskStreamResult>;
}

interface ConsumeSseOptions {
  readonly composed: ComposedDeadlineSignal;
  readonly idleTimeoutMs?: number | undefined;
}

interface SseByteReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
  cancel(reason?: unknown): Promise<unknown>;
  releaseLock(): void;
}

function cancelReaderQuietly(reader: SseByteReader, reason: unknown): void {
  void reader.cancel(reason).then(undefined, (err: unknown) => {
    ignoreExpectedError(err, "stream_closed");
  });
}

function resolveStreamAbortReason(composed: ComposedDeadlineSignal): Error {
  if (composed.didTimeout()) {
    return composed.getTimeoutError() ?? createTimeoutError("SSE stream timed out");
  }
  const reason: unknown = composed.signal.reason;
  return reason instanceof Error ? reason : createAbortError("SSE stream aborted");
}

type SseChunkReadResult = { readonly done: boolean; readonly value?: Uint8Array | undefined };

function readSseChunkWithDeadline(
  reader: SseByteReader,
  options: ConsumeSseOptions,
  onCancel: () => void,
): Promise<SseChunkReadResult> {
  const { composed, idleTimeoutMs } = options;
  return new Promise<SseChunkReadResult>((resolve, reject) => {
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const detach = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      composed.signal.removeEventListener("abort", onAbort);
    };
    const failAndCancel = (reason: Error): void => {
      if (settled) return;
      settled = true;
      detach();
      onCancel();
      cancelReaderQuietly(reader, reason);
      reject(reason);
    };
    const onAbort = (): void => {
      failAndCancel(resolveStreamAbortReason(composed));
    };
    if (composed.signal.aborted) {
      onAbort();
      return;
    }
    composed.signal.addEventListener("abort", onAbort, { once: true });
    if (typeof idleTimeoutMs === "number" && Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        failAndCancel(createTimeoutError(`SSE stream idle timed out after ${idleTimeoutMs}ms`));
      }, idleTimeoutMs);
    }
    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        detach();
        resolve(result);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        if (composed.didTimeout() && !isTimeoutError(err)) {
          reject(composed.getTimeoutError() ?? createTimeoutError("SSE stream timed out"));
          return;
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function resolveIdleTimeoutMs(
  transport: InkadeHttpTransport,
  explicitIdleTimeoutMs: number | undefined,
): number | undefined {
  if (explicitIdleTimeoutMs !== undefined) {
    return explicitIdleTimeoutMs;
  }
  const connTimeout = transport.getConnectionConfig().requestTimeoutMs;
  return connTimeout ?? DEFAULT_REQUEST_TIMEOUT_MS;
}

function isTypedAiSseEvent<TEvent extends { readonly type: string }>(
  raw: unknown,
): raw is TEvent {
  return isPlainRecord(raw) && typeof raw.type === "string" && raw.type.length > 0;
}

function parseAiSseEvent<TEvent extends { readonly type: string }>(
  payload: string,
): TEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
  return isTypedAiSseEvent<TEvent>(parsed) ? parsed : null;
}

async function consumeSseEvents<TEvent extends { readonly type: string }>(
  response: Response,
  emptyMessage: string,
  onEvent: (event: TEvent) => void,
  options: ConsumeSseOptions,
): Promise<void> {
  if (!response.body) {
    throw new InkadeApiError(500, "STREAM_EMPTY", emptyMessage);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let cancelled = false;

  const parser = createParser({
    onEvent(evt) {
      const payload = evt.data.trim();
      if (!payload || payload === "[DONE]") return;
      const event = parseAiSseEvent<TEvent>(payload);
      if (!event) return;
      onEvent(event);
    },
  });

  try {
    while (true) {
      const { done, value } = await readSseChunkWithDeadline(reader, options, () => {
        cancelled = true;
      });
      if (done) break;
      parser.feed(decoder.decode(value, { stream: true }));
    }
    const tail = decoder.decode();
    if (tail) parser.feed(tail);
    parser.reset({ consume: true });
  } catch (err) {
    if (!cancelled) {
      cancelled = true;
      cancelReaderQuietly(reader, err);
    }
    throw err;
  } finally {
    if (!cancelled) {
      try {
        reader.releaseLock();
      } catch (err) {
        ignoreExpectedError(err, "stream_closed");
      }
    }
  }
}

async function runAiRewriteStream(
  transport: InkadeHttpTransport,
  input: AiRewriteStreamInput,
  options?: AiRewriteStreamOptions,
): Promise<string> {
  const composed = composeSignalWithDeadline(options?.signal, options?.timeoutMs, {
    message: `AI rewrite stream timed out after ${options?.timeoutMs}ms`,
  });
  try {
    const response = await transport.requestRaw("/api/v1/ai/rewrite/stream", {
      method: "POST",
      headers: new Headers({ "content-type": "application/json", accept: "text/event-stream" }),
      body: JSON.stringify(input),
      signal: composed.signal,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });

    const state: { fullText: string; finalDoneText: string | null } = {
      fullText: "",
      finalDoneText: null,
    };

    await consumeSseEvents<AiRewriteStreamEvent>(
      response,
      "AI rewrite stream returned no body",
      (event) => {
        if (event.type === "delta") {
          state.fullText += event.text;
          options?.onDelta?.(event.text, state.fullText);
        } else if (event.type === "done") {
          state.finalDoneText = event.fullText;
        } else if (event.type === "error") {
          throw new InkadeApiError(502, event.code ?? "AI_STREAM_ERROR", event.message);
        }
      },
      {
        composed,
        idleTimeoutMs: resolveIdleTimeoutMs(transport, options?.idleTimeoutMs),
      },
    );

    if (state.finalDoneText === null) {
      throw new InkadeApiError(
        502,
        "AI_STREAM_INCOMPLETE",
        "AI rewrite stream ended before completion",
      );
    }
    return state.finalDoneText;
  } finally {
    composed.cleanup();
  }
}

async function runAiAskStream(
  transport: InkadeHttpTransport,
  input: AskRequestInput,
  options?: AskStreamOptions,
): Promise<AskStreamResult> {
  const composed = composeSignalWithDeadline(options?.signal, options?.timeoutMs, {
    message: `Ask stream timed out after ${options?.timeoutMs}ms`,
  });
  try {
    const response = await transport.requestRaw("/api/v1/ask", {
      method: "POST",
      headers: new Headers({ "content-type": "application/json", accept: "text/event-stream" }),
      body: JSON.stringify(input),
      signal: composed.signal,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });

    const state: {
      fullText: string;
      meta: AskStreamMetaEvent | null;
      done: Extract<AskStreamEvent, { readonly type: "done" }> | null;
    } = {
      fullText: "",
      meta: null,
      done: null,
    };

    await consumeSseEvents<AskStreamEvent>(
      response,
      "Ask stream returned no body",
      (event) => {
        if (event.type === "stage") {
          options?.onStage?.(event.step);
        } else if (event.type === "meta") {
          state.meta = {
            retrievalCount: event.retrievalCount,
            provider: event.provider,
            model: event.model,
            fallbackMode: event.fallbackMode,
            citations: event.citations,
          };
          options?.onMeta?.(state.meta);
        } else if (event.type === "delta") {
          state.fullText += event.text;
          options?.onDelta?.(event.text, state.fullText);
        } else if (event.type === "done") {
          state.done = event;
        } else if (event.type === "error") {
          throw new InkadeApiError(502, event.code ?? "ASK_STREAM_ERROR", event.message);
        }
      },
      {
        composed,
        idleTimeoutMs: resolveIdleTimeoutMs(transport, options?.idleTimeoutMs),
      },
    );

    if (state.done === null) {
      throw new InkadeApiError(
        502,
        "ASK_STREAM_INCOMPLETE",
        "Ask stream ended before completion",
      );
    }
    return {
      fullText: state.done.fullText,
      citations: state.done.citations,
      fallbackMode: state.done.fallbackMode,
      provider: state.done.provider,
      model: state.done.model,
      retrievalCount: state.meta?.retrievalCount ?? state.done.citations.length,
    };
  } finally {
    composed.cleanup();
  }
}

export function createAiResource(transport: InkadeHttpTransport): AiResource {
  return {
    async getSettings() {
      const res = await transport.requestContract(GET_AI_SETTINGS_ENDPOINT, {});
      return res.settings;
    },
    async updateSettings(input) {
      const res = await transport.requestContract(PUT_AI_SETTINGS_ENDPOINT, { body: input });
      return res.settings;
    },
    testEmbedding: (input = {}) =>
      transport.requestContract(POST_AI_TEST_EMBEDDING_ENDPOINT, { body: input }),
    rewriteStream: (input, options) => runAiRewriteStream(transport, input, options),
    askStream: (input, options) => runAiAskStream(transport, input, options),
  };
}
