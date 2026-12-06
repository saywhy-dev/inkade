import { streamText, type LanguageModel } from "ai";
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

/**
 * Shared Vercel AI SDK `streamText` consumer handling partial finish-reason termination and abort
 * propagation identically across AI rewrite and Workspace Ask endpoints.
 */
export async function* streamAiModelText(params: {
  readonly model: LanguageModel;
  readonly system: string;
  readonly prompt: string;
  readonly temperature: number;
  readonly signal?: AbortSignal | undefined;
  readonly fallbackStreamErrorMessage?: string | undefined;
  readonly fallbackFetchErrorMessage?: string | undefined;
}): AsyncGenerator<AiTextStreamOutcome, void, void> {
  const { signal } = params;
  try {
    const result = streamText({
      model: params.model,
      system: params.system,
      prompt: params.prompt,
      temperature: params.temperature,
      maxRetries: 0,
      ...(signal ? { abortSignal: signal } : {}),
    });

    let fullText = "";
    for await (const part of result.stream) {
      if (signal?.aborted) {
        yield { type: "aborted" };
        return;
      }
      if (part.type === "text-delta") {
        fullText += part.text;
        yield { type: "delta", text: part.text };
      } else if (part.type === "error") {
        if (fullText.length > 0 && isStreamEndedWithoutFinishReason(part.error)) {
          break;
        }
        const message = extractUpstreamErrorMessage(part.error, params.fallbackStreamErrorMessage);
        yield { type: "error", message, code: "UPSTREAM_ERROR" };
        return;
      }
    }

    yield { type: "done", fullText };
  } catch (err) {
    if (signal?.aborted) {
      yield { type: "aborted" };
      return;
    }
    const message = extractUpstreamErrorMessage(err, params.fallbackFetchErrorMessage);
    yield { type: "error", message, code: "UPSTREAM_FETCH_ERROR" };
  }
}
