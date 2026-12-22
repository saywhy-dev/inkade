import {
  chunkEntityContent,
  parseDocumentOnce,
  tokenizeForFtsIndex,
  type ChunkEntityInput,
  type ChunkingOptions,
  type EntityChunkDraft,
  type ParsedMarkdownDocument,
} from "@inkade/core";
import { computeLocalTextEmbedding } from "../lib/rag.ts";
import { extractPdfDerivatives, type ExtractedPdfDerivatives } from "./blob/processor-types.ts";
import type { PdfExtractionTaskResult } from "./worker/task-specs.ts";
import { toPdfExtractionTaskResult } from "./worker/task-executors.ts";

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
      readonly id: number;
      readonly kind: "tokenize_fts";
      readonly text: string;
    }
  | {
      readonly id: number;
      readonly kind: "extract_pdf";
      /** Transferred from the caller's private copy; this thread becomes the sole owner. */
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: "shutdown";
    };

export interface LargeDocChunkAndEmbedResult {
  readonly drafts: readonly EntityChunkDraft[];
  readonly localVectors: readonly (readonly number[])[] | null;
}

export interface LargeDocChunkAndEmbedWireResult extends LargeDocChunkAndEmbedResult {
  readonly localVectorsBuffer?: Float64Array | null | undefined;
  readonly localVectorDimensions?: number | undefined;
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
      readonly result: LargeDocChunkAndEmbedWireResult;
    }
  | {
      readonly id: number;
      readonly kind: "tokenize_fts";
      readonly ok: true;
      readonly result: string;
    }
  | {
      readonly id: number;
      readonly kind: "extract_pdf";
      readonly ok: true;
      readonly result: PdfExtractionTaskResult;
    }
  | {
      readonly id: number;
      readonly kind: "parse" | "chunk_and_embed" | "tokenize_fts" | "extract_pdf";
      readonly ok: false;
      readonly error: string;
    };

declare const self: {
  onmessage: ((event: MessageEvent<LargeDocWorkerRequest>) => void) | null;
  postMessage(message: LargeDocWorkerResponse, transfer?: Transferable[]): void;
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
    if (req.kind === "tokenize_fts") {
      self.postMessage({
        id: req.id,
        kind: "tokenize_fts",
        ok: true,
        result: tokenizeForFtsIndex(req.text),
      });
      return;
    }
    if (req.kind === "extract_pdf") {
      void extractPdfDerivatives(req.bytes)
        .then((extracted: ExtractedPdfDerivatives) => {
          self.postMessage({
            id: req.id,
            kind: "extract_pdf",
            ok: true,
            result: toPdfExtractionTaskResult(extracted),
          });
        })
        .catch((err: unknown) => {
          self.postMessage({
            id: req.id,
            kind: "extract_pdf",
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return;
    }
    const chunkOptions: ChunkingOptions = {
      ...req.options,
      tokenCounter: req.options?.tokenCounter ?? "estimate",
    };
    const drafts = chunkEntityContent(req.input, chunkOptions);
    if (req.embedLocal && req.dimensions > 0 && drafts.length > 0) {
      const dim = req.dimensions;
      const flat = new Float64Array(drafts.length * dim);
      for (let i = 0; i < drafts.length; i += 1) {
        const draft = drafts[i];
        if (draft) {
          flat.set(computeLocalTextEmbedding(draft.contentText, dim), i * dim);
        }
      }
      self.postMessage(
        {
          id: req.id,
          kind: "chunk_and_embed",
          ok: true,
          result: {
            drafts,
            localVectors: null,
            localVectorsBuffer: flat,
            localVectorDimensions: dim,
          },
        },
        [flat.buffer],
      );
      return;
    }
    self.postMessage({
      id: req.id,
      kind: "chunk_and_embed",
      ok: true,
      result: {
        drafts,
        localVectors: req.embedLocal ? [] : null,
        localVectorsBuffer: null,
        localVectorDimensions: req.dimensions,
      },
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
