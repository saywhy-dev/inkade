import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  createCachedModuleLoader,
  loadAiModule,
  loadAnthropicProviderModule,
  loadOpenAiCompatibleProviderModule,
  loadOpenAiProviderModule,
} from "./ai-runtime.ts";
import {
  createAiSdkEmbeddingModel,
  createChatLanguageModel,
} from "../services/ai-provider-factory.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const SERVER_ROOT = resolve(import.meta.dir, "..");
const AI_RUNTIME_PATH = join(SERVER_ROOT, "lib/ai-runtime.ts");
const IMAGE_OCR_PATH = join(SERVER_ROOT, "services/blob/image-ocr.ts");

const LAZY_AI_PRODUCTION_FILES = [
  "apps/server/src/services/ai-provider-factory.ts",
  "apps/server/src/lib/ai-stream.ts",
  "apps/server/src/services/blob/image-ocr.ts",
  "apps/server/src/services/pdf-service.ts",
  "apps/server/src/services/briefing/commands.ts",
  "apps/server/src/services/semantic/embedding-providers.ts",
] as const;

async function runSubprocessJson(
  script: string,
  cwd: string,
  env?: Record<string, string | undefined>,
): Promise<unknown> {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-ai-runtime-test-"));
  const stdoutPath = join(tempDir, "stdout.txt");
  const stderrPath = join(tempDir, "stderr.txt");
  try {
    // Redirect stdio to files: Bun 1.3.14 can return 0 bytes from `stdout: "pipe"` after JSDOM tests in the same worker.
    const proc = Bun.spawnSync([process.execPath, "-e", script], {
      cwd,
      ...(env ? { env } : {}),
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    const stderr = await Bun.file(stderrPath).text();
    expect(proc.exitCode, `subprocess failed (exit=${proc.exitCode}): ${stderr}`).toBe(0);
    const stdout = await Bun.file(stdoutPath).text();
    return JSON.parse(stdout) as unknown;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("ai-runtime lazy loading", () => {
  test("caches one in-flight promise across concurrent callers and clears cache on rejection", async () => {
    let attempts = 0;
    const loader = createCachedModuleLoader(async () => {
      attempts += 1;
      await Promise.resolve();
      if (attempts === 1) throw new Error("transient load failure");
      return { ok: true, attempt: attempts };
    });

    const firstA = loader();
    const firstB = loader();
    expect(firstA).toBe(firstB);
    const results = await Promise.allSettled([firstA, firstB]);
    expect(results[0]?.status).toBe("rejected");
    expect(results[1]?.status).toBe("rejected");
    expect(attempts).toBe(1);

    const retryA = loader();
    const retryB = loader();
    expect(retryA).toBe(retryB);
    const [valA, valB] = await Promise.all([retryA, retryB]);
    expect(valA).toBe(valB);
    expect(valA).toEqual({ ok: true, attempt: 2 });
    expect(attempts).toBe(2);
    expect(loader()).toBe(retryA);
  });

  test("reuses singleton promises for all AI SDK modules", async () => {
    const aiP1 = loadAiModule();
    const aiP2 = loadAiModule();
    const openaiP1 = loadOpenAiProviderModule();
    const openaiP2 = loadOpenAiProviderModule();
    const anthropicP1 = loadAnthropicProviderModule();
    const anthropicP2 = loadAnthropicProviderModule();
    const compatP1 = loadOpenAiCompatibleProviderModule();
    const compatP2 = loadOpenAiCompatibleProviderModule();

    expect(aiP1).toBe(aiP2);
    expect(openaiP1).toBe(openaiP2);
    expect(anthropicP1).toBe(anthropicP2);
    expect(compatP1).toBe(compatP2);

    const [aiMod, openaiMod, anthropicMod, compatMod] = await Promise.all([
      aiP1,
      openaiP1,
      anthropicP1,
      compatP1,
    ]);
    expect(typeof aiMod.generateText).toBe("function");
    expect(typeof aiMod.streamText).toBe("function");
    expect(typeof aiMod.embed).toBe("function");
    expect(typeof aiMod.embedMany).toBe("function");
    expect(typeof openaiMod.createOpenAI).toBe("function");
    expect(typeof anthropicMod.createAnthropic).toBe("function");
    expect(typeof compatMod.createOpenAICompatible).toBe("function");
  });

  test("eliminates static ai/@ai-sdk/* imports from all 6 production files in the bundled module graph", async () => {
    const script = `
      import { mkdtempSync, rmSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { join } from "node:path";
      const entrypoints = ${JSON.stringify(LAZY_AI_PRODUCTION_FILES)};
      const outdir = mkdtempSync(join(tmpdir(), "inkade-ai-graph-"));
      try {
        const res = await Bun.build({ entrypoints, target: "bun", splitting: true, outdir, metafile: true });
        if (!res.success) {
          throw new Error("Bun.build failed for AI entrypoints");
        }
        const offenders = [];
        for (const file of entrypoints) {
          const imports = res.metafile?.inputs?.[file]?.imports ?? [];
          for (const imp of imports) {
            if (imp.kind === "import-statement" && (imp.path.includes("/ai@") || imp.path.includes("@ai-sdk/"))) {
              offenders.push({ file, import: imp.path });
            }
          }
        }
        console.log(JSON.stringify({ offenders }));
      } finally {
        rmSync(outdir, { recursive: true, force: true });
      }
    `;
    const parsed = (await runSubprocessJson(script, REPO_ROOT)) as {
      offenders: Array<{ file: string; import: string }>;
    };
    expect(parsed.offenders).toEqual([]);
  });

  test("returns synchronous v4 lazy model handles and passes image-ocr bytes without copying", async () => {
    const chat = createChatLanguageModel({
      provider: "openai",
      baseUrl: "https://example.invalid/v1",
      model: "mock-chat",
      apiKey: "sk-test",
    });
    expect(typeof chat).toBe("object");
    if (typeof chat !== "string") {
      expect(chat.specificationVersion).toBe("v4");
      expect(chat.provider).toBe("openai.chat");
      expect(chat.modelId).toBe("mock-chat");
    }

    const anthropic = createChatLanguageModel({
      provider: "anthropic",
      baseUrl: "https://example.invalid/v1",
      model: "mock-claude",
      apiKey: "sk-test",
    });
    expect(typeof anthropic).toBe("object");
    if (typeof anthropic !== "string") {
      expect(anthropic.provider).toBe("anthropic.messages");
    }

    const embedding = createAiSdkEmbeddingModel({
      provider: "openai",
      baseUrl: "https://example.invalid/v1",
      model: "text-embedding-3-small",
      apiKey: "sk-test",
    });
    expect(typeof embedding).toBe("object");
    if (typeof embedding !== "string") {
      expect(embedding.specificationVersion).toBe("v4");
      expect(embedding.provider).toBe("openai.embedding");
      expect(embedding.modelId).toBe("text-embedding-3-small");
      const maxInputBytesSym = Symbol.for("vercel.ai.embeddingModel.maxInputBytesPerCall");
      const maxInputBytesVal: unknown = Reflect.get(embedding, maxInputBytesSym);
      expect(maxInputBytesVal).toBeInstanceOf(Promise);
      expect(await maxInputBytesVal).toBe(300_000);
    }

    const script = `
      import { mock } from "bun:test";
      let capturedData = null;
      mock.module(${JSON.stringify(AI_RUNTIME_PATH)}, () => ({
        loadAiModule: () => Promise.resolve({
          generateText: (args) => {
            const parts = args.messages[0].content;
            capturedData = parts.find((part) => part.type === "file")?.data ?? null;
            return Promise.resolve({ text: "OK" });
          },
        }),
        loadOpenAiProviderModule: () => Promise.reject(new Error("unused")),
        loadAnthropicProviderModule: () => Promise.reject(new Error("unused")),
        loadOpenAiCompatibleProviderModule: () => Promise.resolve({
          createOpenAICompatible: () => ({ chatModel: () => ({}) }),
        }),
      }));
      const { createWorkspaceImageOcrExtractor } = await import(${JSON.stringify(IMAGE_OCR_PATH)});
      const inputBytes = new Uint8Array([137, 80, 78, 71]);
      const extractor = createWorkspaceImageOcrExtractor({
        kernel: { tx: { isInTransaction: () => false }, workspaceAuth: {} },
        transport: { allowLocalForTest: true, resolveDns: () => Promise.resolve(["127.0.0.1"]), fetchFn: fetch },
      });
      const out = await extractor(
        {
          workspaceId: "ws_test",
          blobId: "att_test",
          mimeType: "image/png",
          bytes: inputBytes,
          imageOcrSettings: {
            enabled: true,
            provider: "openai",
            baseUrl: "https://example.invalid/v1",
            model: "mock-vision",
            apiKey: "sk-test",
          },
        },
        { format: "png", width: 1, height: 1 },
      );
      console.log(JSON.stringify({ out, sameRef: capturedData === inputBytes }));
    `;
    const parsed = (await runSubprocessJson(script, SERVER_ROOT, {
      ...process.env,
      INKADE_LOG_LEVEL: "silent",
    })) as {
      out: string | null;
      sameRef: boolean;
    };
    expect(parsed).toEqual({ out: "OK", sameRef: true });
  });
});
