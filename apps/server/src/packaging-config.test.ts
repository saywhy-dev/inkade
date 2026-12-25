import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

async function readRepo(relPath: string): Promise<string> {
  return await Bun.file(join(REPO_ROOT, relPath)).text();
}

interface ComposeService {
  readonly image?: string;
  readonly build?: { readonly context?: string; readonly dockerfile?: string };
  readonly container_name?: string;
  readonly command?: readonly string[];
  readonly profiles?: readonly string[];
  readonly user?: string;
  readonly ports?: readonly string[];
  readonly volumes?: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
  readonly depends_on?: Readonly<Record<string, { readonly condition?: string }>> | readonly string[];
  readonly healthcheck?: { readonly test?: readonly string[] };
  readonly stop_grace_period?: string;
}

interface ComposeFile {
  readonly services: Readonly<Record<string, ComposeService>>;
}

async function parseCompose(relPath: string): Promise<{ raw: string; compose: ComposeFile }> {
  const raw = await readRepo(relPath);
  const compose = parse(raw) as ComposeFile;
  expect(compose.services).toBeDefined();
  return { raw, compose };
}

describe("split-plane docker-compose.split.yml contract", () => {
  test("inkade-api is the single remote-mode writer sharing the default image and data volume", async () => {
    const { compose } = await parseCompose("docker-compose.split.yml");
    const { compose: defaultCompose } = await parseCompose("docker-compose.yml");
    const api = compose.services["inkade-api"];
    expect(api).toBeDefined();
    if (!api) return;

    expect(api.image).toBe("inkade:latest");
    expect(api.build).toEqual({ context: ".", dockerfile: "Dockerfile" });
    expect(api.image).toBe(defaultCompose.services.inkade?.image);
    expect(api.volumes).toContain("inkade_data:/data");
    expect(api.ports).toContain("${PORT:-3456}:3456");
    expect(api.stop_grace_period).toBe("30s");
    expect(api.healthcheck?.test?.join(" ")).toContain("http://127.0.0.1:3456/api/v1/health");

    const env = api.environment ?? {};
    expect(env.INKADE_WORKER_MODE).toBe("remote");
    expect(env.INKADE_WORKER_SECRET).toContain(
      "INKADE_WORKER_SECRET:?INKADE_WORKER_SECRET (>=32 chars) is required",
    );
    expect(env.INKADE_SQLITE_WAL_CLEANUP).toBe("${INKADE_SQLITE_WAL_CLEANUP:-true}");

    // Full S3 / Sync / Auth passthrough (same knobs as the stock single-container compose).
    for (const key of [
      "INKADE_BLOB_DRIVER",
      "INKADE_BLOB_S3_ENDPOINT",
      "INKADE_BLOB_S3_BUCKET",
      "INKADE_BLOB_S3_REGION",
      "INKADE_BLOB_S3_ACCESS_KEY_ID",
      "INKADE_BLOB_S3_SECRET_ACCESS_KEY",
      "INKADE_SYNC_STAGING_DIR",
      "INKADE_AUTH_SECRET",
      "INKADE_BASE_URL",
      "INKADE_TRUST_PROXY",
    ]) {
      expect(env[key]).toBeDefined();
    }
  });

  test("inkade-worker reuses the image with a WORKDIR-matching command and zero state surface", async () => {
    const { compose } = await parseCompose("docker-compose.split.yml");
    const dockerfile = await readRepo("Dockerfile");
    const worker = compose.services["inkade-worker"];
    const api = compose.services["inkade-api"];
    expect(worker).toBeDefined();
    if (!worker) return;

    expect(dockerfile).toContain("WORKDIR /app");
    expect(dockerfile).toContain('CMD ["bun", "apps/server/dist/index.js"]');
    expect(worker.image).toBe(api?.image);
    expect(worker.build).toEqual(api?.build);
    expect(worker.command).toEqual(["bun", "apps/server/dist/worker.js"]);
    expect(worker.container_name).toBeUndefined();
    expect(worker.volumes).toBeUndefined();
    expect(worker.ports).toBeUndefined();
    expect(worker.stop_grace_period).toBe("30s");
    expect(worker.depends_on).toEqual({ "inkade-api": { condition: "service_healthy" } });

    const env = worker.environment ?? {};
    expect(env.INKADE_API_BASE_URL).toBe("http://inkade-api:3456");
    expect(env.INKADE_WORKER_SECRET).toContain(
      "INKADE_WORKER_SECRET:?INKADE_WORKER_SECRET (>=32 chars) is required",
    );
    expect(env.INKADE_WORKER_KINDS).toContain("fts_tokenize,blob_extract_pdf");
    expect(env.INKADE_WORKER_LEASE_MS).toBeDefined();
    expect(env.INKADE_WORKER_CLAIM_WAIT_MS).toBeDefined();
  });

  test("litestream profile runs as UID 1000:1000 with its config and dedicated credentials", async () => {
    const { compose } = await parseCompose("docker-compose.split.yml");
    const litestream = compose.services.litestream;
    expect(litestream).toBeDefined();
    if (!litestream) return;

    expect(litestream.profiles).toEqual(["litestream"]);
    expect(litestream.image).toStartWith("litestream/litestream:");
    expect(litestream.user).toBe("1000:1000");
    expect(litestream.command).toEqual(["replicate", "-config", "/etc/litestream/litestream.yml"]);
    expect(litestream.volumes).toContain("inkade_data:/data");
    expect(litestream.volumes).toContain(
      "./deploy/litestream.yml:/etc/litestream/litestream.yml:ro",
    );
    const env = litestream.environment ?? {};
    expect(env.AWS_ACCESS_KEY_ID).toBe("${LITESTREAM_S3_ACCESS_KEY_ID:-}");
    expect(env.AWS_SECRET_ACCESS_KEY).toBe("${LITESTREAM_S3_SECRET_ACCESS_KEY:-}");
  });

  test("minio profile is present and explicitly marked development/test only", async () => {
    const { raw, compose } = await parseCompose("docker-compose.split.yml");
    const minio = compose.services.minio;
    expect(minio).toBeDefined();
    if (!minio) return;

    expect(minio.profiles).toEqual(["minio"]);
    expect(minio.image).toStartWith("minio/minio:");
    expect(minio.command?.slice(0, 1)).toEqual(["server"]);
    expect(raw).toMatch(/minio:[\s\S]*?Development\/test only/i);
  });

  test("default single-container compose keeps embedded mode with safe worker defaults", async () => {
    const { compose: defaultCompose } = await parseCompose("docker-compose.yml");
    expect(Object.keys(defaultCompose.services)).toEqual(["inkade"]);
    const env = defaultCompose.services.inkade?.environment ?? {};
    expect(env.INKADE_WORKER_MODE).toBe("${INKADE_WORKER_MODE:-embedded}");
    expect(env.INKADE_WORKER_SECRET).toBe("${INKADE_WORKER_SECRET:-}");
    expect(env.LITESTREAM_S3_ACCESS_KEY_ID).toBe("${LITESTREAM_S3_ACCESS_KEY_ID:-}");
    expect(env.LITESTREAM_S3_SECRET_ACCESS_KEY).toBe("${LITESTREAM_S3_SECRET_ACCESS_KEY:-}");
  });
});
