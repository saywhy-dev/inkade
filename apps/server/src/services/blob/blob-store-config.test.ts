import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { InkadeError, isInkadeError } from "@inkade/core";
import {
  createBlobObjectStoreFromConfig,
  resolveBlobStoreConfigFromEnv,
} from "./blob-store-config.ts";

const DATA_DIR = "/tmp/inkade-config-test/data";
const DB_PATH = join(DATA_DIR, "inkade.db");

function baseEnv(
  overrides: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    INKADE_BLOB_S3_ENDPOINT: "https://s3.example.com",
    INKADE_BLOB_S3_BUCKET: "my-bucket",
    INKADE_BLOB_S3_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
    INKADE_BLOB_S3_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    ...overrides,
  };
}

function resolveConfig(env: Record<string, string | undefined>) {
  return resolveBlobStoreConfigFromEnv({ env, dataDir: DATA_DIR, dbPath: DB_PATH });
}

function expectConfigError(
  env: Record<string, string | undefined>,
  options?: {
    readonly dataDir?: string;
    readonly dbPath?: string;
    readonly attachmentsRoot?: string;
    readonly syncStagingDir?: string;
  },
): InkadeError {
  try {
    resolveBlobStoreConfigFromEnv({
      env,
      dataDir: options?.dataDir ?? DATA_DIR,
      dbPath: options?.dbPath ?? DB_PATH,
      ...(options?.attachmentsRoot !== undefined
        ? { attachmentsRoot: options.attachmentsRoot }
        : {}),
      ...(options?.syncStagingDir !== undefined
        ? { syncStagingDir: options.syncStagingDir }
        : {}),
    });
  } catch (err) {
    expect(isInkadeError(err)).toBe(true);
    return err as InkadeError;
  }
  throw new Error("Expected blob store config resolution to fail");
}

describe("blob-store-config", () => {
  test("defaults to local driver with <dataDir>/sync-staging and validates non-overlapping paths", () => {
    const config = resolveConfig({});
    expect(config.driver).toBe("local");
    expect(config.paths.dataDir).toBe(resolve(DATA_DIR));
    expect(config.paths.dbDir).toBe(dirname(resolve(DB_PATH)));
    expect(config.paths.attachmentsRoot).toBe(resolve(DATA_DIR, "attachments"));
    expect(config.paths.syncStagingDir).toBe(resolve(DATA_DIR, "sync-staging"));
    expect(config.paths.syncLegacyDir).toBe(resolve(DATA_DIR, "sync-blobs"));
    const store = createBlobObjectStoreFromConfig(config);
    expect(store.driver).toBe("local");
  });

  test("honours INKADE_SYNC_STAGING_DIR and explicit syncStagingDir overrides", () => {
    const fromEnv = resolveConfig({
      INKADE_SYNC_STAGING_DIR: "/tmp/inkade-config-test/custom-staging",
    });
    expect(fromEnv.paths.syncStagingDir).toBe(resolve("/tmp/inkade-config-test/custom-staging"));
    const fromInput = resolveBlobStoreConfigFromEnv({
      env: { INKADE_SYNC_STAGING_DIR: "/tmp/inkade-config-test/env-staging" },
      dataDir: DATA_DIR,
      dbPath: DB_PATH,
      syncStagingDir: "/tmp/inkade-config-test/input-staging",
    });
    expect(fromInput.paths.syncStagingDir).toBe(resolve("/tmp/inkade-config-test/input-staging"));
  });

  test("parses valid S3 config defaults and overrides", () => {
    const defaults = resolveConfig({ ...baseEnv(), INKADE_BLOB_DRIVER: "s3" });
    expect(defaults.driver).toBe("s3");
    if (defaults.driver !== "s3") throw new Error("Expected s3 config");
    expect(defaults.s3.endpoint).toBe("https://s3.example.com");
    expect(defaults.s3.region).toBe("auto");
    expect(defaults.s3.prefix).toBe("");
    expect(defaults.s3.forcePathStyle).toBe(true);
    expect(defaults.s3.conditionalPut).toBe("if-none-match");
    expect(defaults.s3.timeoutMs).toBe(15_000);

    const custom = resolveConfig(
      baseEnv({
        INKADE_BLOB_DRIVER: "s3",
        INKADE_BLOB_S3_ENDPOINT: "https://s3.example.com/storage/",
        INKADE_BLOB_S3_BUCKET: "abc.123",
        INKADE_BLOB_S3_REGION: "us-east-1",
        INKADE_BLOB_S3_PREFIX: "/tenant/inkade/",
        INKADE_BLOB_S3_FORCE_PATH_STYLE: "false",
        INKADE_BLOB_S3_CONDITIONAL_PUT: "head-fallback",
        INKADE_BLOB_S3_TIMEOUT_MS: "2500",
      }),
    );
    if (custom.driver !== "s3") throw new Error("Expected s3 config");
    expect(custom.s3.endpoint).toBe("https://s3.example.com/storage");
    expect(custom.s3.bucket).toBe("abc.123");
    expect(custom.s3.region).toBe("us-east-1");
    expect(custom.s3.prefix).toBe("tenant/inkade");
    expect(custom.s3.forcePathStyle).toBe(false);
    expect(custom.s3.conditionalPut).toBe("head-fallback");
    expect(custom.s3.timeoutMs).toBe(2500);
    const store = createBlobObjectStoreFromConfig(custom, {
      fetchFn: () => Promise.resolve(new Response(null, { status: 404 })),
    });
    expect(store.driver).toBe("s3");
  });

  test("fails closed on invalid driver, bucket, conditional put, boolean, and timeout values", () => {
    expectConfigError({ INKADE_BLOB_DRIVER: "gcs" });
    expectConfigError({ INKADE_BLOB_DRIVER: "S3" });
    expectConfigError({ INKADE_BLOB_DRIVER: "s3", ...baseEnv({ INKADE_BLOB_S3_BUCKET: undefined }) });
    for (const bucket of ["ab", "UpperCase", "bad..bucket", "192.168.1.1", "-bad", "bad-", "a_b"]) {
      expectConfigError({ INKADE_BLOB_DRIVER: "s3", ...baseEnv({ INKADE_BLOB_S3_BUCKET: bucket }) });
    }
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_CONDITIONAL_PUT: "always" }),
    });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_FORCE_PATH_STYLE: "maybe" }),
    });
    for (const timeout of ["0", "-1", "1.5", "abc", "15000ms", "300001"]) {
      expectConfigError({
        INKADE_BLOB_DRIVER: "s3",
        ...baseEnv({ INKADE_BLOB_S3_TIMEOUT_MS: timeout }),
      });
    }
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_REGION: "us east 1" }),
    });
    const maxTimeout = resolveConfig({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_TIMEOUT_MS: "300000" }),
    });
    if (maxTimeout.driver !== "s3") throw new Error("Expected s3 config");
    expect(maxTimeout.s3.timeoutMs).toBe(300_000);
  });

  test("fails closed on missing or invalid S3 endpoint, metadata hosts, and insecure HTTP in production", () => {
    expectConfigError({ INKADE_BLOB_DRIVER: "s3", ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: undefined }) });
    expectConfigError({ INKADE_BLOB_DRIVER: "s3", ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "not a url" }) });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "ftp://s3.example.com" }),
    });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "https://user:pass@s3.example.com" }),
    });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "https://:@s3.example.com" }),
    });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "https://s3.example.com?x=1" }),
    });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "https://s3.example.com#frag" }),
    });
    for (const endpoint of [
      "http://169.254.169.254",
      "http://metadata.google.internal",
      "http://[fe80::1]",
      "http://0.0.0.0",
      "https://[fd00:ec2::254]",
      "https://100.100.100.200",
      "https://metadata.google.internal.",
      "https://instance-data.",
      "https://foo.internal.",
    ]) {
      expectConfigError({
        INKADE_BLOB_DRIVER: "s3",
        ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: endpoint }),
      });
    }
    for (const endpoint of [
      "https://192.168.1.50:9000",
      "http://10.0.0.5:9000",
      "https://[fd12:3456::1]:9000",
    ]) {
      const allowedMinio = resolveConfig({
        NODE_ENV: "test",
        INKADE_BLOB_DRIVER: "s3",
        ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: endpoint }),
      });
      expect(allowedMinio.driver).toBe("s3");
    }
    for (const endpoint of [
      "https://127.0.0.1:9000",
      "https://[2606:4700:4700::1111]:9000",
    ]) {
      expectConfigError({
        INKADE_BLOB_DRIVER: "s3",
        ...baseEnv({
          INKADE_BLOB_S3_ENDPOINT: endpoint,
          INKADE_BLOB_S3_FORCE_PATH_STYLE: "false",
        }),
      });
    }
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ NODE_ENV: "production", INKADE_BLOB_S3_ENDPOINT: "http://s3.example.com" }),
    });
    const allowed = resolveConfig({
      NODE_ENV: "production",
      INKADE_BLOB_DRIVER: "s3",
      INKADE_BLOB_S3_ENDPOINT: "http://s3.example.com",
      INKADE_BLOB_S3_ALLOW_INSECURE_HTTP: "true",
      INKADE_BLOB_S3_BUCKET: "my-bucket",
      INKADE_BLOB_S3_ACCESS_KEY_ID: "key",
      INKADE_BLOB_S3_SECRET_ACCESS_KEY: "secret",
    });
    expect(allowed.driver).toBe("s3");
    const devHttp = resolveConfig(
      baseEnv({ INKADE_BLOB_DRIVER: "s3", INKADE_BLOB_S3_ENDPOINT: "http://s3.example.com" }),
    );
    expect(devHttp.driver).toBe("s3");
  });

  test("validates S3 prefix segments and rejects missing credentials", () => {
    for (const prefix of ["a/../b", "a/./b", "a/%2f/b", "a\\b", "a/\u0001b", "a//b"]) {
      expectConfigError({
        INKADE_BLOB_DRIVER: "s3",
        ...baseEnv({ INKADE_BLOB_S3_PREFIX: prefix }),
      });
    }
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ACCESS_KEY_ID: "   " }),
    });
    expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_SECRET_ACCESS_KEY: "" }),
    });
  });

  test("redacts access key, secret, and endpoint credentials from config errors", () => {
    const accessKey = "AKIASECRETACCESSKEY";
    const secretKey = "super-secret-config-value";
    const err = expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({
        INKADE_BLOB_S3_ACCESS_KEY_ID: accessKey,
        INKADE_BLOB_S3_SECRET_ACCESS_KEY: secretKey,
        INKADE_BLOB_S3_BUCKET: "BadBucket",
      }),
    });
    expect(err.message).not.toContain(accessKey);
    expect(err.message).not.toContain(secretKey);
    const credentialErr = expectConfigError({
      INKADE_BLOB_DRIVER: "s3",
      ...baseEnv({ INKADE_BLOB_S3_ENDPOINT: "https://user:super-secret-pass@s3.example.com" }),
    });
    expect(credentialErr.message).not.toContain("super-secret-pass");
  });

  test("trims whitespace-only sync staging overrides back to the default", () => {
    const fromEnv = resolveConfig({ INKADE_SYNC_STAGING_DIR: "   " });
    expect(fromEnv.paths.syncStagingDir).toBe(resolve(DATA_DIR, "sync-staging"));
    const fromInput = resolveBlobStoreConfigFromEnv({
      env: {},
      dataDir: DATA_DIR,
      dbPath: DB_PATH,
      syncStagingDir: "   ",
    });
    expect(fromInput.paths.syncStagingDir).toBe(resolve(DATA_DIR, "sync-staging"));
  });

  test("rejects symlink aliases that overlap protected blob, sync, and database directories", () => {
    const root = mkdtempSync(join(tmpdir(), "inkade-blob-symlink-"));
    try {
      const dataDir = join(root, "data");
      const dbPath = join(dataDir, "inkade.db");
      mkdirSync(join(dataDir, "attachments", "sub"), { recursive: true });
      mkdirSync(join(dataDir, "sync-blobs"), { recursive: true });
      const linkAttachments = join(root, "link-attachments");
      symlinkSync(join(dataDir, "attachments"), linkAttachments);
      const linkSyncBlobs = join(root, "link-sync-blobs");
      symlinkSync(join(dataDir, "sync-blobs"), linkSyncBlobs);
      const linkData = join(root, "link-data");
      symlinkSync(dataDir, linkData);
      const linkAttachmentsSub = join(root, "link-attachments-sub");
      symlinkSync(join(dataDir, "attachments", "sub"), linkAttachmentsSub);

      for (const stagingDir of [
        linkAttachments,
        join(linkAttachments, "sub"),
        linkSyncBlobs,
        linkData,
        linkAttachmentsSub,
      ]) {
        const err = expectConfigError(
          { INKADE_SYNC_STAGING_DIR: stagingDir },
          { dataDir, dbPath },
        );
        expect(err.code).toBe("VALIDATION_ERROR");
      }
      const dbInLegacy = expectConfigError(
        {},
        { dataDir, dbPath: join(dataDir, "sync-blobs", "inkade.db") },
      );
      expect(dbInLegacy.code).toBe("VALIDATION_ERROR");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects overlapping staging, attachments, legacy sync-blobs, and database directories", () => {
    const dataDir = resolve(DATA_DIR);
    const attachments = join(dataDir, "attachments");
    expectConfigError(
      { INKADE_SYNC_STAGING_DIR: attachments },
      { dataDir, dbPath: DB_PATH },
    );
    expectConfigError(
      { INKADE_SYNC_STAGING_DIR: dataDir },
      { dataDir, dbPath: DB_PATH },
    );
    expectConfigError(
      { INKADE_SYNC_STAGING_DIR: join(dataDir, "sync-blobs") },
      { dataDir, dbPath: DB_PATH },
    );
    expectConfigError(
      {},
      { dataDir, dbPath: DB_PATH, attachmentsRoot: join(dataDir, "sync-staging") },
    );
    expectConfigError(
      {},
      { dataDir, dbPath: DB_PATH, attachmentsRoot: join(dataDir, "sync-blobs", "attachments") },
    );
    expectConfigError(
      { INKADE_SYNC_STAGING_DIR: dataDir },
      { dataDir, dbPath: DB_PATH },
    );
    expectConfigError(
      { INKADE_SYNC_STAGING_DIR: join(dataDir, "db-dir") },
      { dataDir, dbPath: join(dataDir, "db-dir", "inkade.db") },
    );
    expectConfigError(
      {},
      { dataDir, dbPath: join(dataDir, "attachments", "inkade.db") },
    );
    expectConfigError(
      { INKADE_SYNC_STAGING_DIR: "/tmp" },
      { dataDir: "/tmp/inkade-config-test/nested/data", dbPath: "/tmp/inkade-config-test/nested/data/inkade.db" },
    );
  });
});
