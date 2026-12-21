import {
  chunkEntityContent,
  parseDocumentOnce,
  type ChunkEntityInput,
  type ChunkingOptions,
  type EntityChunkDraft,
  type ParsedMarkdownDocument,
} from "@inkade/core";
import { computeLocalTextEmbedding } from "../lib/rag.ts";

export type LargeDocWorkerRequest =
  | {
      readonly id: number;
      readonly kind: "parse";
      readonly markdown: string;
    }
  | {
      readonly id: number;
      readonly kind: "chunk_and_embed";
      readonly input: ChunkEntityInput;
      readonly options?: ChunkingOptions | undefined;
      readonly embedLocal: boolean;
      readonly dimensions: number;
    }
  | {
      readonly kind: "shutdown";
    };

export interface LargeDocChunkAndEmbedResult {
  readonly drafts: readonly EntityChunkDraft[];
  readonly localVectors: readonly (readonly number[])[] | null;
}

export type LargeDocWorkerResponse =
  | {
      readonly id: number;
      readonly kind: "parse";
      readonly ok: true;
      readonly result: ParsedMarkdownDocument;
    }
  | {
      readonly id: number;
      readonly kind: "chunk_and_embed";
      readonly ok: true;
      readonly result: LargeDocChunkAndEmbedResult;
    }
  | {
      readonly id: number;
      readonly kind: "parse" | "chunk_and_embed";
      readonly ok: false;
      readonly error: string;
    };

declare const self: {
  onmessage: ((event: MessageEvent<LargeDocWorkerRequest>) => void) | null;
  postMessage(message: LargeDocWorkerResponse): void;
  close(): void;
};

self.onmessage = (event: MessageEvent<LargeDocWorkerRequest>) => {
  const req = event.data;
  if (req.kind === "shutdown") {
    self.close();
    return;
  }
  try {
    if (req.kind === "parse") {
      self.postMessage({
        id: req.id,
        kind: "parse",
        ok: true,
        result: parseDocumentOnce(req.markdown),
      });
      return;
    }
    const chunkOptions: ChunkingOptions = {
      ...req.options,
      tokenCounter: req.options?.tokenCounter ?? "estimate",
    };
    const drafts = chunkEntityContent(req.input, chunkOptions);
    const localVectors = req.embedLocal
      ? drafts.map((draft) => computeLocalTextEmbedding(draft.contentText, req.dimensions))
      : null;
    self.postMessage({
      id: req.id,
      kind: "chunk_and_embed",
      ok: true,
      result: { drafts, localVectors },
    });
  } catch (err) {
    self.postMessage({
      id: req.id,
      kind: req.kind,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
