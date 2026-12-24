import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { Hono } from "hono";
import { createSqliteDatabase, DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeApp } from "./app.ts";
import { createServerLogger } from "./logger.ts";
import { registerStaticSpaRoutes } from "./routes/static-spa.ts";
import type { InkadeAppEnv } from "./types.ts";
import {
  acquireSidecarLock,
  bindSidecarServer,
  detectCloudSyncedPath,
  removeLocalServerDiscoveryFile,
  runStartupHotBackup,
  SidecarLockError,
  startStdinEofWatchdog,
  writeLocalServerDiscoveryFile,
} from "./sidecar-runtime.ts";
import { cleanupAllTestServers, makeOwnerPrincipal, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

const REPO_ROOT = resolve(import.meta.dir, "../../..");

describe("Sidecar Runtime, Lock, Cloud Guard & Security Hardening", () => {
  test("detectCloudSyncedPath catches iCloud, OneDrive, Dropbox, Google Drive, Syncthing, and symlinks", () => {
    expect(
      detectCloudSyncedPath("/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/Inkade"),
    ).toMatchObject({ isCloudSynced: true, provider: "iCloud" });

    expect(detectCloudSyncedPath("/Users/alice/iCloud Drive/Inkade")).toMatchObject({
      isCloudSynced: true,
      provider: "iCloud",
    });

    expect(detectCloudSyncedPath("/Users/alice/OneDrive - Contoso/Inkade")).toMatchObject({
      isCloudSynced: true,
      provider: "OneDrive",
    });

    expect(detectCloudSyncedPath("/Users/alice/Dropbox/Inkade")).toMatchObject({
      isCloudSynced: true,
      provider: "Dropbox",
    });

    expect(
      detectCloudSyncedPath("/Users/alice/Library/CloudStorage/GoogleDrive-a@b.com/My Drive/Inkade"),
    ).toMatchObject({ isCloudSynced: true, provider: "Google Drive" });

    const dir = mkdtempSync(join(tmpdir(), "inkade-cloud-detect-"));
    try {
      const syncthingRoot = join(dir, "synced-notes");
      mkdirSync(join(syncthingRoot, ".stfolder"), { recursive: true });
      const nested = join(syncthingRoot, "sub/inkade");
      expect(detectCloudSyncedPath(nested)).toMatchObject({
        isCloudSynced: true,
        provider: "Syncthing",
      });

      const dropboxDir = join(dir, "Dropbox/inkade-vault");
      mkdirSync(dropboxDir, { recursive: true });
      const localLink = join(dir, "safe-looking-link");
      symlinkSync(dropboxDir, localLink);

      const symResult = detectCloudSyncedPath(join(localLink, "nested-new"));
      expect(symResult.isCloudSynced).toBe(true);
      expect(symResult.provider).toBe("Dropbox");
      expect(symResult.resolvedPath).toContain("Dropbox");

      const safeLocal = join(dir, "plain-local/data");
      mkdirSync(safeLocal, { recursive: true });
      expect(detectCloudSyncedPath(safeLocal).isCloudSynced).toBe(false);
      expect(detectCloudSyncedPath(safeLocal).provider).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("acquireSidecarLock enforces mutual exclusion, cleans up on release, and recovers stale dead-PID locks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sidecar-lock-"));
    try {
      const handle = acquireSidecarLock(dir);
      expect(existsSync(handle.lockPath)).toBe(true);

      let lockError: unknown;
      try {
        acquireSidecarLock(dir);
      } catch (err) {
        lockError = err;
      }
      expect(lockError).toBeInstanceOf(SidecarLockError);
      expect((lockError as SidecarLockError).holderPid).toBe(process.pid);

      handle.release();
      expect(existsSync(handle.lockPath)).toBe(false);

      // Simulate stale lock from an exited process (spawn a short-lived `true` or dead pid)
      const deadProc = Bun.spawnSync(["true"]);
      expect(deadProc.exitCode).toBe(0);
      writeFileSync(
        join(dir, "sidecar.lock"),
        JSON.stringify({ pid: 999_999_999, lockToken: "dead-token", createdAt: "2020-01-01T00:00:00Z" }),
        "utf8",
      );

      const recovered = acquireSidecarLock(dir);
      expect(existsSync(recovered.lockPath)).toBe(true);
      const content = JSON.parse(await readFile(recovered.lockPath, "utf8")) as { pid: number };
      expect(content.pid).toBe(process.pid);
      recovered.release();
      expect(existsSync(recovered.lockPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bindSidecarServer binds strictly to 127.0.0.1 and falls back from preferred port on EADDRINUSE", async () => {
    const blocker = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("blocker"),
    });
    const busyPort = blocker.port!;
    let serverA: ReturnType<typeof bindSidecarServer> | null = null;
    let serverB: ReturnType<typeof bindSidecarServer> | null = null;

    try {
      // Occupied preferredPort falls back cleanly to ephemeral :0 on 127.0.0.1
      serverA = bindSidecarServer(() => new Response("fallback-ok"), undefined, busyPort);
      expect(serverA.hostname).toBe("127.0.0.1");
      expect(serverA.port).not.toBe(busyPort);
      const resA = await fetch(`http://127.0.0.1:${serverA.port}/`);
      expect(await resA.text()).toBe("fallback-ok");

      // Free preferredPort binds to that exact port on 127.0.0.1
      await blocker.stop(true);
      serverB = bindSidecarServer(() => new Response("preferred-ok"), undefined, busyPort);
      expect(serverB.hostname).toBe("127.0.0.1");
      expect(serverB.port).toBe(busyPort);
      const resB = await fetch(`http://127.0.0.1:${busyPort}/`);
      expect(await resB.text()).toBe("preferred-ok");
    } finally {
      await blocker.stop(true);
      await serverA?.stop(true);
      await serverB?.stop(true);
    }
  });

  test("writeLocalServerDiscoveryFile uses 0600 permissions, persists secret strictly for 127.0.0.1, and removeLocalServerDiscoveryFile checks pid ownership", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-discovery-"));
    const prevSecret = process.env.INKADE_SIDECAR_SECRET;
    try {
      const configDir = join(dir, "config");
      const filePath = writeLocalServerDiscoveryFile(
        {
          url: "http://127.0.0.1:3456",
          port: 3456,
          pid: process.pid,
          serverInstanceId: "srv_test_discovery",
          dataDir: join(dir, "data"),
          updatedAt: new Date().toISOString(),
          secret: "a".repeat(64),
        },
        configDir,
      );

      expect(existsSync(filePath)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(configDir).mode & 0o777).toBe(0o700);
        expect(statSync(filePath).mode & 0o777).toBe(0o600);
      }
      const written = JSON.parse(await readFile(filePath, "utf8")) as { secret?: string };
      expect(written.secret).toBe("a".repeat(64));

      // Falls back to INKADE_SIDECAR_SECRET when caller omits info.secret
      process.env.INKADE_SIDECAR_SECRET = "d".repeat(64);
      writeLocalServerDiscoveryFile(
        {
          url: "http://127.0.0.1:3456",
          port: 3456,
          pid: process.pid,
          serverInstanceId: "srv_test_discovery",
          dataDir: join(dir, "data"),
          updatedAt: new Date().toISOString(),
        },
        configDir,
      );
      const writtenFromEnv = JSON.parse(await readFile(filePath, "utf8")) as { secret?: string };
      expect(writtenFromEnv.secret).toBe("d".repeat(64));

      // Rejects non-127.0.0.1 or port-mismatched URLs before touching disk
      expect(() =>
        writeLocalServerDiscoveryFile(
          {
            url: "http://0.0.0.0:3456",
            port: 3456,
            pid: process.pid,
            serverInstanceId: "srv_bad",
            dataDir: join(dir, "data"),
            updatedAt: new Date().toISOString(),
            secret: "e".repeat(64),
          },
          configDir,
        ),
      ).toThrow(/non-loopback/i);

      // Mismatched PID must not delete another instance's discovery file.
      removeLocalServerDiscoveryFile(process.pid + 12345, configDir);
      expect(existsSync(filePath)).toBe(true);

      removeLocalServerDiscoveryFile(process.pid, configDir);
      expect(existsSync(filePath)).toBe(false);
    } finally {
      if (prevSecret === undefined) {
        delete process.env.INKADE_SIDECAR_SECRET;
      } else {
        process.env.INKADE_SIDECAR_SECRET = prevSecret;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("startStdinEofWatchdog fires exactly once on EOF and runStartupHotBackup rotates to 3 backups", async () => {
    const stream = new PassThrough();
    let eofCalls = 0;
    let resolveEof!: () => void;
    const eofFired = new Promise<void>((resolve) => {
      resolveEof = resolve;
    });
    const stop = startStdinEofWatchdog(() => {
      eofCalls += 1;
      resolveEof();
    }, stream);
    stream.write("ping\n");
    stream.end();
    await Promise.race([
      eofFired,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("EOF watchdog did not fire")), 1000)),
    ]);
    expect(eofCalls).toBe(1);
    stop();

    const dir = mkdtempSync(join(tmpdir(), "inkade-startup-backup-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "inkade.db"), { useInlineMigrations: true });
      for (let i = 0; i < 4; i += 1) {
        runStartupHotBackup(bundle.sqlite, dir);
      }
      const backups = readdirSync(join(dir, "backups")).filter((n) => n.startsWith("startup-"));
      expect(backups).toHaveLength(3);
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stopping the stdin watchdog detaches listeners and pauses the resumed stream", () => {
    const stream = new PassThrough();
    let eofCalls = 0;
    const stop = startStdinEofWatchdog(() => {
      eofCalls += 1;
    }, stream);
    expect(stream.isPaused()).toBe(false);

    stop();
    stop();
    expect(stream.isPaused()).toBe(true);
    expect(stream.listenerCount("end")).toBe(0);
    expect(stream.listenerCount("close")).toBe(0);
    expect(stream.listenerCount("data")).toBe(0);
    expect(stream.listenerCount("error")).toBe(0);

    stream.end();
    expect(eofCalls).toBe(0);
  });

  test("enforces X-Inkade-Sidecar-Secret CSRF defense while preserving /health, scoped Bearer tokens, and /internal/shutdown", async () => {
    const secret = "f".repeat(64);
    let shutdownRequested = 0;
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-sidecar-sec-",
      localAutoAuth: true,
      sandboxSameSite: true,
      sidecarSecret: secret,
      onShutdownRequest: () => {
        shutdownRequested += 1;
      },
    });

    // Seed allowed & secret spaces + scoped API token
    const owner = makeOwnerPrincipal();
    const spcSecret = await instance.services.space.createSpace(owner, {
      name: "Private Vault",
      slug: "private-vault",
    });
    const secretDoc = await instance.services.document.createDocument(owner, {
      spaceId: spcSecret.id,
      kind: "article",
      title: "Secret Doc",
      contentMarkdown: "Confidential",
    });
    const allowedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Doc",
      contentMarkdown: "Public research",
    });

    const issued = await instance.services.token.createToken(owner, {
      name: "clipper-scoped",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    // 1. GET /api/v1/health stays public for local-probe discovery
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    expect(healthRes.status).toBe(200);

    // 2. Random webpage CSRF/SSRF without secret (even with localAutoAuth=true) is blocked 403
    const noSecretWhoami = await fetch(`${baseUrl}/api/v1/whoami`);
    expect(noSecretWhoami.status).toBe(403);
    const wrongSecretWhoami = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { "x-inkade-sidecar-secret": "0".repeat(64) },
    });
    expect(wrongSecretWhoami.status).toBe(403);

    const noSecretMcp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(noSecretMcp.status).toBe(403);

    // Invalid Bearer token must NOT bypass sidecar gate on public /api/v1/* endpoints
    const bogusBearerBootstrap = await fetch(`${baseUrl}/api/v1/bootstrap`, {
      headers: { authorization: "Bearer ink_invalid_bogus" },
    });
    expect(bogusBearerBootstrap.status).toBe(401);

    // 3. Valid X-Inkade-Sidecar-Secret grants Tauri WebView access
    const okWhoami = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { "x-inkade-sidecar-secret": secret },
    });
    expect(okWhoami.status).toBe(200);
    const okBody = (await okWhoami.json()) as { serverInstanceId?: string };
    expect(okBody.serverInstanceId).toBe(instance.services.serverInstanceId);

    // 4. CORS preflight advertises X-Inkade-Sidecar-Secret and X-Inkade-Total-Chunks
    const corsRes = await fetch(`${baseUrl}/api/v1/whoami`, {
      method: "OPTIONS",
      headers: {
        origin: "tauri://localhost",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,x-inkade-sidecar-secret,x-inkade-total-chunks",
      },
    });
    expect(corsRes.status).toBe(204);
    const allowedHeadersLower = corsRes.headers.get("access-control-allow-headers")?.toLowerCase() ?? "";
    expect(allowedHeadersLower).toContain("x-inkade-sidecar-secret");
    expect(allowedHeadersLower).toContain("x-inkade-total-chunks");

    // 4b. Tauri WebView cross-origin POST mutations (e.g. /sync/pull, /documents) with valid secret
    // pass sandboxSameSite CSRF guard, while evil origins or missing secrets stay blocked 403.
    const tauriPostOk = await fetch(`${baseUrl}/api/v1/sync/pull`, {
      method: "POST",
      headers: {
        origin: "tauri://localhost",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
        "x-inkade-sidecar-secret": secret,
      },
      body: JSON.stringify({ clientId: "tauri-test-client", mode: "delta" }),
    });
    expect(tauriPostOk.status).toBe(200);
    expect(tauriPostOk.headers.get("access-control-allow-origin")).toBe("tauri://localhost");

    const tauriPostMissingSecret = await fetch(`${baseUrl}/api/v1/sync/pull`, {
      method: "POST",
      headers: {
        origin: "tauri://localhost",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "tauri-test-client", mode: "delta" }),
    });
    expect(tauriPostMissingSecret.status).toBe(403);

    const evilOriginWithSecret = await fetch(`${baseUrl}/api/v1/sync/pull`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
        "x-inkade-sidecar-secret": secret,
      },
      body: JSON.stringify({ clientId: "tauri-test-client", mode: "delta" }),
    });
    expect(evilOriginWithSecret.status).toBe(403);

    // 5. Scoped Bearer token passes through WITHOUT X-Inkade-Sidecar-Secret and enforces TokenScope
    const bearerWhoami = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(bearerWhoami.status).toBe(200);

    const bearerAllowedDoc = await fetch(`${baseUrl}/api/v1/documents/${allowedDoc.id}`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(bearerAllowedDoc.status).toBe(200);

    const bearerForbiddenDoc = await fetch(`${baseUrl}/api/v1/documents/${secretDoc.id}`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(bearerForbiddenDoc.status).toBe(404);

    // 5b. /api/auth/* is protected by X-Inkade-Sidecar-Secret when sidecarSecret is configured
    const authNoSecret = await fetch(`${baseUrl}/api/auth/get-session`);
    expect(authNoSecret.status).toBe(403);

    const authSignUpNoSecret = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Attacker", email: "evil@local.test", password: "Password123!" }),
    });
    expect(authSignUpNoSecret.status).toBe(403);

    const authWithSecret = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: { "x-inkade-sidecar-secret": secret },
    });
    expect(authWithSecret.status).toBe(200);

    // 5c. GET /api/v1/session/boot honors X-Inkade-Sidecar-Secret fail-closed boundary
    const revokedSidecarIssued = await instance.services.token.createToken(owner, {
      name: "sidecar-revoked",
      scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });
    await instance.services.token.revokeToken(owner, revokedSidecarIssued.token.id);

    const bootNoSecret = await fetch(`${baseUrl}/api/v1/session/boot`);
    expect(bootNoSecret.status).toBe(403);

    const bootWrongSecret = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { "x-inkade-sidecar-secret": "0".repeat(64) },
    });
    expect(bootWrongSecret.status).toBe(403);

    const bootBogusBearerNoSecret = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { authorization: "Bearer ink_invalid_sidecar_probe" },
    });
    expect(bootBogusBearerNoSecret.status).toBe(401);

    const bootRevokedBearerNoSecret = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { authorization: `Bearer ${revokedSidecarIssued.rawToken}` },
    });
    expect(bootRevokedBearerNoSecret.status).toBe(401);

    const bootWithSecret = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { "x-inkade-sidecar-secret": secret },
    });
    expect(bootWithSecret.status).toBe(200);
    expect(bootWithSecret.headers.get("cache-control")).toBe("no-store, private");
    const bootVaryLower = (bootWithSecret.headers.get("vary") ?? "").toLowerCase();
    expect(bootVaryLower).toContain("authorization");
    expect(bootVaryLower).toContain("cookie");
    expect(bootVaryLower).toContain("x-inkade-workspace");
    const bootWithSecretJson = (await bootWithSecret.json()) as {
      authenticated: boolean;
      authStatus: string;
      bootstrap: { serverInstanceId?: string };
      whoami?: { serverInstanceId?: string };
    };
    expect(bootWithSecretJson.authenticated).toBe(true);
    expect(bootWithSecretJson.authStatus).toBe("authenticated");
    expect(bootWithSecretJson.bootstrap.serverInstanceId).toBe(instance.services.serverInstanceId);
    expect(bootWithSecretJson.whoami?.serverInstanceId).toBe(instance.services.serverInstanceId);

    const bootWithSecretRevoked = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: {
        "x-inkade-sidecar-secret": secret,
        authorization: `Bearer ${revokedSidecarIssued.rawToken}`,
      },
    });
    expect(bootWithSecretRevoked.status).toBe(200);
    const bootWithSecretRevokedJson = (await bootWithSecretRevoked.json()) as Record<string, unknown>;
    expect(bootWithSecretRevokedJson.authenticated).toBe(false);
    expect(bootWithSecretRevokedJson.authStatus).toBe("token_revoked");
    expect(bootWithSecretRevokedJson.whoami ?? null).toBeNull();
    expect(bootWithSecretRevokedJson.spaces ?? null).toBeNull();
    expect(bootWithSecretRevokedJson.workspaceSummary ?? null).toBeNull();

    const bootWithSecretBogus = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: {
        "x-inkade-sidecar-secret": secret,
        authorization: "Bearer ink_invalid_sidecar_probe",
      },
    });
    expect(bootWithSecretBogus.status).toBe(200);
    expect(await bootWithSecretBogus.json()).toMatchObject({
      authenticated: false,
      authStatus: "invalid_token",
    });

    const bootScopedBearer = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(bootScopedBearer.status).toBe(200);
    const bootScopedText = await bootScopedBearer.text();
    expect(bootScopedText).not.toContain(spcSecret.id);
    expect(bootScopedText).not.toContain(secretDoc.title);
    const bootScopedJson = JSON.parse(bootScopedText) as {
      authenticated: boolean;
      authStatus: string;
      spaces: readonly { id: string }[];
    };
    expect(bootScopedJson.authenticated).toBe(true);
    expect(bootScopedJson.authStatus).toBe("authenticated");
    expect(bootScopedJson.spaces.map((s) => s.id)).toContain(DEFAULT_SPACE_IDS.research);

    // 6. POST /internal/shutdown requires X-Inkade-Sidecar-Secret (never Bearer token)
    const shutdownNoAuth = await fetch(`${baseUrl}/internal/shutdown`, { method: "POST" });
    expect(shutdownNoAuth.status).toBe(401);

    const shutdownBearerOnly = await fetch(`${baseUrl}/internal/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    expect(shutdownBearerOnly.status).toBe(401);

    const shutdownWrong = await fetch(`${baseUrl}/internal/shutdown`, {
      method: "POST",
      headers: { "x-inkade-sidecar-secret": "wrong" },
    });
    expect(shutdownWrong.status).toBe(403);

    const shutdownOk = await fetch(`${baseUrl}/internal/shutdown`, {
      method: "POST",
      headers: { "x-inkade-sidecar-secret": secret },
    });
    expect(shutdownOk.status).toBe(200);
    expect(await shutdownOk.json()).toEqual({ ok: true, status: "shutting_down" });
    expect(shutdownRequested).toBe(1);
  });

  test("sidecar entrypoint refuses cloud-synced dataDir with exit code 22 and shuts down cleanly on stdin EOF", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-sidecar-proc-"));
    try {
      const dropboxDir = join(dir, "Dropbox/inkade");
      mkdirSync(dropboxDir, { recursive: true });
      const symlinkDir = join(dir, "linked-vault");
      symlinkSync(dropboxDir, symlinkDir);

      const blockedProc = Bun.spawn(["bun", "run", "apps/server/src/index.ts"], {
        cwd: REPO_ROOT,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          INKADE_SIDECAR_MODE: "true",
          INKADE_SIDECAR_SECRET: "b".repeat(64),
          INKADE_DATA_DIR: symlinkDir,
          INKADE_DB_PATH: join(symlinkDir, "inkade.db"),
          INKADE_CONFIG_DIR: join(dir, "config-blocked"),
        },
      });
      const blockedCode = await blockedProc.exited;
      const blockedErr = await new Response(blockedProc.stderr).text();
      expect(blockedCode).toBe(22);
      expect(blockedErr).toContain("Dropbox");

      // Normal local dir + stdin EOF clean exit + WAL checkpoint + lock removal
      const safeDataDir = join(dir, "local-data");
      const safeConfigDir = join(dir, "local-config");
      const eofProc = Bun.spawn(["bun", "run", "apps/server/src/index.ts"], {
        cwd: REPO_ROOT,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          INKADE_SIDECAR_MODE: "true",
          INKADE_SIDECAR_SECRET: "c".repeat(64),
          INKADE_DATA_DIR: safeDataDir,
          INKADE_DB_PATH: join(safeDataDir, "inkade.db"),
          INKADE_CONFIG_DIR: safeConfigDir,
          INKADE_LOCAL_AUTO_AUTH: "true",
          INKADE_SIDECAR_PORT: "0",
        },
      });

      const reader = eofProc.stdout.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let readyLine: { type?: string; url?: string; port?: number } | null = null;
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !readyLine) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        for (const line of buf.split("\n")) {
          if (line.trim().startsWith("{")) {
            try {
              const parsed = JSON.parse(line) as { type?: string; url?: string; port?: number };
              if (parsed.type === "sidecar_ready") {
                readyLine = parsed;
                break;
              }
            } catch {
              /* ignore partial line */
            }
          }
        }
      }
      reader.releaseLock();

      expect(readyLine?.type).toBe("sidecar_ready");
      expect(readyLine?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(existsSync(join(safeDataDir, "sidecar.lock"))).toBe(true);
      const discoveryPath = join(safeConfigDir, "local-server.json");
      expect(existsSync(discoveryPath)).toBe(true);
      const discoveryObj = JSON.parse(await readFile(discoveryPath, "utf8")) as { secret?: string };
      expect(discoveryObj.secret).toBe("c".repeat(64));

      // Close stdin to trigger stdin EOF watchdog
      await eofProc.stdin.end();
      const exitCode = await Promise.race([
        eofProc.exited,
        Bun.sleep(4_000).then(() => -1),
      ]);
      expect(exitCode).toBe(0);
      expect(existsSync(join(safeDataDir, "sidecar.lock"))).toBe(false);
      expect(existsSync(discoveryPath)).toBe(false);
      expect(existsSync(join(safeDataDir, "inkade.db-wal"))).toBe(false);
      expect(existsSync(join(safeDataDir, "inkade.db-shm"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("sidecar entrypoint registers SIGTERM and stdin EOF handlers before emitting sidecar_ready", async () => {
    for (let round = 0; round < 5; round += 1) {
      const dir = mkdtempSync(join(tmpdir(), `inkade-sidecar-sigterm-${round}-`));
      try {
        const safeDataDir = join(dir, "local-data");
        const safeConfigDir = join(dir, "local-config");
        const secret = "d".repeat(64);
        const proc = Bun.spawn(["bun", "run", "apps/server/src/index.ts"], {
          cwd: REPO_ROOT,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            INKADE_SIDECAR_MODE: "true",
            INKADE_SIDECAR_SECRET: secret,
            INKADE_DATA_DIR: safeDataDir,
            INKADE_DB_PATH: join(safeDataDir, "inkade.db"),
            INKADE_CONFIG_DIR: safeConfigDir,
            INKADE_LOCAL_AUTO_AUTH: "true",
            INKADE_SIDECAR_PORT: "0",
          },
        });

        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let readyLine: { type?: string; url?: string; port?: number } | null = null;
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline && !readyLine) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += decoder.decode(chunk.value, { stream: true });
          for (const line of buf.split("\n")) {
            if (line.trim().startsWith("{")) {
              try {
                const parsed = JSON.parse(line) as { type?: string; url?: string; port?: number };
                if (parsed.type === "sidecar_ready") {
                  readyLine = parsed;
                  break;
                }
              } catch {
                /* ignore partial line */
              }
            }
          }
        }
        reader.releaseLock();
        expect(readyLine?.type).toBe("sidecar_ready");

        // Immediately send SIGTERM (and close stdin on final round) with zero sleep.
        proc.kill("SIGTERM");
        if (round === 4) {
          try {
            void Promise.resolve(proc.stdin.end()).catch(() => undefined);
          } catch {
            /* already closed */
          }
        }
        const exitCode = await Promise.race([
          proc.exited,
          Bun.sleep(5_000).then(() => -1),
        ]);
        expect(exitCode).toBe(0);
        expect(proc.signalCode).toBeNull();
        expect(existsSync(join(safeDataDir, "sidecar.lock"))).toBe(false);
        expect(existsSync(join(safeConfigDir, "local-server.json"))).toBe(false);
        expect(existsSync(join(safeDataDir, "inkade.db-wal"))).toBe(false);
        expect(existsSync(join(safeDataDir, "inkade.db-shm"))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, { timeout: 30_000 });

  test("static-spa fallback serves 200 HTML shell for / and SPA routes when webDistDir is missing without altering /api or /mcp 404s", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-spa-fallback-"));
    try {
      const app = createInkadeApp({
        dbPath: join(dir, "inkade.db"),
        dataDir: dir,
        localAutoAuth: true,
        webDistDir: join(dir, "nonexistent-web-dist"),
        enableBriefingScheduler: false,
      });
      await app.ready;
      try {
        const rootRes = await app.fetch(new Request("http://127.0.0.1/"));
        expect(rootRes.status).toBe(200);
        expect(rootRes.headers.get("content-type")).toContain("text/html");
        const rootHtml = await rootRes.text();
        expect(rootHtml).toContain('<div id="root"');

        const settingsRes = await app.fetch(
          new Request("http://127.0.0.1/settings?section=sync"),
        );
        expect(settingsRes.status).toBe(200);
        expect(await settingsRes.text()).toContain('<div id="root"');

        const api404 = await app.fetch(new Request("http://127.0.0.1/api/v1/does-not-exist"));
        expect(api404.status).toBe(404);

        const mcp404 = await app.fetch(new Request("http://127.0.0.1/mcp/does-not-exist"));
        expect(mcp404.status).toBe(404);

        const asset404 = await app.fetch(new Request("http://127.0.0.1/assets/missing.js"));
        expect(asset404.status).toBe(404);
      } finally {
        app.close();
      }

      const wasmDistDir = join(dir, "wasm-dist");
      mkdirSync(join(wasmDistDir, "assets"), { recursive: true });
      writeFileSync(join(wasmDistDir, "index.html"), "<!doctype html><html><body></body></html>");
      writeFileSync(join(wasmDistDir, "assets", "wa-sqlite-test.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d]));
      const wasmApp = createInkadeApp({
        dbPath: join(dir, "wasm-mime.db"),
        dataDir: dir,
        localAutoAuth: true,
        webDistDir: wasmDistDir,
        enableBriefingScheduler: false,
      });
      await wasmApp.ready;
      try {
        const wasmRes = await wasmApp.fetch(
          new Request("http://127.0.0.1/assets/wa-sqlite-test.wasm"),
        );
        expect(wasmRes.status).toBe(200);
        expect(wasmRes.headers.get("content-type")).toBe("application/wasm");
      } finally {
        wasmApp.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("static-spa replaces existing <base href=\"/\"> cleanly when serving behind X-Forwarded-Prefix without emitting duplicate base tags", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-spa-base-"));
    try {
      const distDir = join(dir, "dist");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(
        join(distDir, "index.html"),
        '<!doctype html><html><head><meta charset="UTF-8" /><base href="/" /><script src="./assets/index.js"></script></head><body><div id="root"></div></body></html>',
      );
      const app = createInkadeApp({
        dbPath: join(dir, "inkade.db"),
        dataDir: dir,
        localAutoAuth: true,
        webDistDir: distDir,
        enableBriefingScheduler: false,
        trustProxy: true,
      });
      await app.ready;
      try {
        const res = await app.fetch(
          new Request("http://127.0.0.1/inkade/docs/doc_123", {
            headers: { "x-forwarded-prefix": "/inkade" },
          }),
        );
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain('<base href="/inkade/" />');
        expect(html.match(/<base\b/gi)).toHaveLength(1);
        expect(html).toContain('<meta name="inkade-base-path" content="/inkade" />');
        expect(html).not.toContain("window.__INKADE_BASE_PATH__");

        const untrustedApp = createInkadeApp({
          dbPath: join(dir, "untrusted.db"),
          dataDir: dir,
          localAutoAuth: true,
          webDistDir: distDir,
          enableBriefingScheduler: false,
          trustProxy: false,
        });
        try {
          await untrustedApp.ready;
          const spoofed = await untrustedApp.fetch(
            new Request("http://127.0.0.1/", {
              headers: { "x-forwarded-prefix": "/evil" },
            }),
          );
          const spoofedHtml = await spoofed.text();
          expect(spoofedHtml).toContain('<base href="/" />');
          expect(spoofedHtml).not.toContain("/evil");
        } finally {
          untrustedApp.close();
        }
      } finally {
        app.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("static-spa negotiates precompressed br/gz siblings with encoding-distinct ETags, bounded mtimeMs LRU cache, mutable prewarm-manifest.json, and post-rewrite HTML ETags", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-spa-cache-"));
    try {
      const distDir = join(dir, "dist");
      const assetsDir = join(distDir, "assets");
      mkdirSync(assetsDir, { recursive: true });

      writeFileSync(
        join(distDir, "index.html"),
        '<!doctype html><html><head><title>Inkade</title></head><body><div id="root"></div></body></html>',
      );
      writeFileSync(join(distDir, "prewarm-manifest.json"), JSON.stringify({ urls: ["./assets/chunk-main.js"] }));

      const jsSource = `export const v = ${JSON.stringify("chunk-payload-".repeat(80))};\n`;
      const jsBytes = Buffer.from(jsSource, "utf8");
      const jsBr = brotliCompressSync(jsBytes);
      const jsGz = gzipSync(jsBytes);
      writeFileSync(join(assetsDir, "chunk-main.js"), jsBytes);
      writeFileSync(join(assetsDir, "chunk-main.js.br"), jsBr);
      writeFileSync(join(assetsDir, "chunk-main.js.gz"), jsGz);

      const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
      writeFileSync(join(assetsDir, "raw-only.wasm"), wasmBytes);

      let seoTitle = "Initial SEO Doc";
      const seoDescription = "First summary";
      const app = new Hono<InkadeAppEnv>();
      registerStaticSpaRoutes(app, {
        webDistDir: distDir,
        configuredBasePath: "/",
        trustProxy: true,
        logger: createServerLogger({ level: "silent" }),
        publicSeoServices: {
          share: {
            getPublicShare: () =>
              Promise.resolve({
                document: {
                  title: seoTitle,
                  excerpt: seoDescription,
                  contentMarkdown: seoDescription,
                },
              }),
          } as never,
          publicSite: {} as never,
        },
      });

      // 1. Precompressed negotiation (br > gzip > identity) and encoding-distinct ETags
      const brRes = await app.request("http://127.0.0.1/assets/chunk-main.js", {
        headers: { "accept-encoding": "gzip, deflate, br" },
      });
      expect(brRes.status).toBe(200);
      expect(brRes.headers.get("content-encoding")).toBe("br");
      expect(brRes.headers.get("vary")).toContain("Accept-Encoding");
      expect(brRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const brEtag = brRes.headers.get("etag")!;
      expect(brEtag).toContain("-br");
      expect(brotliDecompressSync(new Uint8Array(await brRes.arrayBuffer())).toString("utf8")).toBe(jsSource);

      const gzRes = await app.request("http://127.0.0.1/assets/chunk-main.js", {
        headers: { "accept-encoding": "gzip, br;q=0" },
      });
      expect(gzRes.status).toBe(200);
      expect(gzRes.headers.get("content-encoding")).toBe("gzip");
      const gzEtag = gzRes.headers.get("etag")!;
      expect(gzEtag).toContain("-gz");
      expect(gunzipSync(new Uint8Array(await gzRes.arrayBuffer())).toString("utf8")).toBe(jsSource);

      const rawRes = await app.request("http://127.0.0.1/assets/chunk-main.js");
      expect(rawRes.status).toBe(200);
      expect(rawRes.headers.get("content-encoding")).toBeNull();
      const rawEtag = rawRes.headers.get("etag")!;
      expect(rawEtag).toContain("-id");
      expect(await rawRes.text()).toBe(jsSource);

      expect(new Set([brEtag, gzEtag, rawEtag]).size).toBe(3);

      // 304 for matching variant ETag, 200 if variant mismatches or ETag stale
      const br304 = await app.request("http://127.0.0.1/assets/chunk-main.js", {
        headers: { "accept-encoding": "br", "if-none-match": brEtag },
      });
      expect(br304.status).toBe(304);

      const crossVariant200 = await app.request("http://127.0.0.1/assets/chunk-main.js", {
        headers: { "accept-encoding": "gzip", "if-none-match": brEtag },
      });
      expect(crossVariant200.status).toBe(200);

      const mismatched200 = await app.request("http://127.0.0.1/assets/chunk-main.js", {
        headers: { "accept-encoding": "br", "if-none-match": '"stale-etag"' },
      });
      expect(mismatched200.status).toBe(200);

      // Missing precompressed siblings safely fall back to raw bytes
      const rawWasm = await app.request("http://127.0.0.1/assets/raw-only.wasm", {
        headers: { "accept-encoding": "br, gzip" },
      });
      expect(rawWasm.status).toBe(200);
      expect(rawWasm.headers.get("content-encoding")).toBeNull();
      expect(rawWasm.headers.get("content-type")).toBe("application/wasm");
      expect(new Uint8Array(await rawWasm.arrayBuffer())).toEqual(wasmBytes);

      // 2. Path traversal attempts and missing /assets/* paths must return 404
      expect((await app.request("http://127.0.0.1/%2e%2e%2fpackage.json")).status).toBe(404);
      expect((await app.request("http://127.0.0.1/assets/%2e%2e%2fsecret")).status).toBe(404);
      expect((await app.request("http://127.0.0.1/%2e%2e%2fsecret")).status).toBe(404);
      expect((await app.request("http://127.0.0.1/assets/missing-extensionless")).status).toBe(404);
      expect((await app.request("http://127.0.0.1/assets/missing-chunk.js")).status).toBe(404);

      // 3. prewarm-manifest.json uses mutable shell no-cache + 304 revalidation
      const manifest200 = await app.request("http://127.0.0.1/prewarm-manifest.json");
      expect(manifest200.status).toBe(200);
      expect(manifest200.headers.get("cache-control")).toBe("no-cache");
      const manifestEtag = manifest200.headers.get("etag")!;
      const manifest304 = await app.request("http://127.0.0.1/prewarm-manifest.json", {
        headers: { "if-none-match": manifestEtag },
      });
      expect(manifest304.status).toBe(304);

      // 4. mtimeMs invalidation evicts updated asset on disk
      const updatedSource = 'export const v = "updated-hot-chunk";\n';
      writeFileSync(join(assetsDir, "hot.js"), 'export const v = "initial-hot-chunk";\n');
      const hotInitial = await app.request("http://127.0.0.1/assets/hot.js");
      const hotInitialEtag = hotInitial.headers.get("etag")!;
      expect(await hotInitial.text()).toContain("initial-hot-chunk");

      const nextTime = new Date(Date.now() + 5_000);
      writeFileSync(join(assetsDir, "hot.js"), updatedSource);
      utimesSync(join(assetsDir, "hot.js"), nextTime, nextTime);
      const hotUpdated = await app.request("http://127.0.0.1/assets/hot.js", {
        headers: { "if-none-match": hotInitialEtag },
      });
      expect(hotUpdated.status).toBe(200);
      expect(await hotUpdated.text()).toBe(updatedSource);

      // 5. Post-rewrite HTML ETag invalidates cleanly when SEO metadata or X-Forwarded-Prefix changes
      const shareInitial = await app.request("http://127.0.0.1/alpha/share/tok_post_etag", {
        headers: { "x-forwarded-prefix": "/alpha" },
      });
      expect(shareInitial.status).toBe(200);
      expect(shareInitial.headers.get("cache-control")).toBe("no-cache");
      const shareEtagAlpha = shareInitial.headers.get("etag")!;
      expect(await shareInitial.text()).toContain("Initial SEO Doc");

      // Exact same prefix + SEO -> 304
      const share304 = await app.request("http://127.0.0.1/alpha/share/tok_post_etag", {
        headers: { "x-forwarded-prefix": "/alpha", "if-none-match": shareEtagAlpha },
      });
      expect(share304.status).toBe(304);

      // Different X-Forwarded-Prefix with old ETag -> MUST return 200, never stale 304
      const sharePrefixChanged = await app.request("http://127.0.0.1/beta/share/tok_post_etag", {
        headers: { "x-forwarded-prefix": "/beta", "if-none-match": shareEtagAlpha },
      });
      expect(sharePrefixChanged.status).toBe(200);
      const betaHtml = await sharePrefixChanged.text();
      expect(betaHtml).toContain('<meta name="inkade-base-path" content="/beta" />');
      expect(sharePrefixChanged.headers.get("etag")).not.toBe(shareEtagAlpha);

      // Updated SEO metadata with old ETag -> MUST return 200, never stale 304
      seoTitle = "Updated SEO Title v2";
      const shareSeoChanged = await app.request("http://127.0.0.1/alpha/share/tok_post_etag", {
        headers: { "x-forwarded-prefix": "/alpha", "if-none-match": shareEtagAlpha },
      });
      expect(shareSeoChanged.status).toBe(200);
      expect(await shareSeoChanged.text()).toContain("Updated SEO Title v2");
      expect(shareSeoChanged.headers.get("etag")).not.toBe(shareEtagAlpha);

      // 6. Bounded LRU (> 64 entries) stays healthy without throwing
      for (let idx = 0; idx < 70; idx += 1) {
        writeFileSync(join(assetsDir, `lru-${idx}.js`), `export const idx = ${idx};`);
        const res = await app.request(`http://127.0.0.1/assets/lru-${idx}.js`);
        expect(res.status).toBe(200);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
