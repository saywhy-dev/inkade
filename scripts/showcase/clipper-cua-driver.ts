/**
 * Reusable local `cua-driver` + real Google Chrome Incognito helpers for
 * Inkade Web Clipper MV3 showcase capture.
 *
 * Keeps macOS CUA window management, isolated ephemeral Inkade server lifecycle,
 * and PNG Retina cropping modular and free of hardcoded user paths.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { seedShowcase } from "../seed-showcase.ts";

export interface CuaWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CuaWindowInfo {
  readonly window_id: number;
  readonly pid: number;
  readonly title: string;
  readonly layer: number;
  readonly is_on_screen: boolean;
  readonly bounds: CuaWindowBounds;
}

export interface CuaElement {
  readonly element_token: string;
  readonly element_index: number;
  readonly role: string;
  readonly label?: string;
  readonly value?: string;
  readonly frame?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

export interface CuaWindowState {
  readonly window_title?: string;
  readonly elements?: readonly CuaElement[];
  readonly tree_markdown?: string;
}

export function runCua<T = Record<string, unknown>>(tool: string, args: unknown): T {
  const proc = Bun.spawnSync(["cua-driver", "call", tool, JSON.stringify(args)], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  const stdout = proc.stdout.toString();
  if (proc.exitCode !== 0) {
    throw new Error(`cua-driver ${tool} failed (exit ${proc.exitCode}): ${stdout} ${proc.stderr.toString()}`);
  }
  const parsed: unknown = JSON.parse(stdout);
  return parsed as T;
}

export function assertCuaPrerequisites(chromeBin: string, extensionDir: string): void {
  const cuaCheck = Bun.spawnSync(["cua-driver", "permissions", "status"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (cuaCheck.exitCode !== 0) {
    throw new Error(
      `cua-driver is unavailable or lacks permissions. Install CuaDriver.app and run "cua-driver permissions status".`,
    );
  }
  if (!Bun.which("sips")) {
    throw new Error("macOS sips binary not found; CUA Retina capture requires macOS.");
  }
  const chromeCheck = Bun.spawnSync([chromeBin, "--version"], { stdout: "pipe", stderr: "pipe" });
  if (chromeCheck.exitCode !== 0) {
    throw new Error(`Google Chrome binary not executable at ${chromeBin}. Override via INKADE_CHROME_BIN.`);
  }
  if (!Bun.file(join(extensionDir, "manifest.json")).size) {
    throw new Error(
      `Built MV3 Chrome bundle missing at ${extensionDir}. Run "bun run --filter @inkade/clipper build" first.`,
    );
  }
}

export function cropRetinaDesktopWindow(params: {
  readonly desktopPngPath: string;
  readonly outPath: string;
  readonly frame: CuaWindowBounds;
  readonly scale?: number;
}): void {
  const scale = params.scale ?? 2;
  const top = Math.round(params.frame.y * scale);
  const left = Math.round(params.frame.x * scale);
  const height = Math.round(params.frame.height * scale);
  const width = Math.round(params.frame.width * scale);
  const res = Bun.spawnSync(
    [
      "sips",
      "--cropOffset",
      String(top),
      String(left),
      "--cropToHeightWidth",
      String(height),
      String(width),
      params.desktopPngPath,
      "--out",
      params.outPath,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (res.exitCode !== 0) {
    throw new Error(`sips crop failed: ${res.stderr.toString()}`);
  }
}

function allocateFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => rejectPort(new Error("Failed to allocate loopback port")));
        return;
      }
      const bound = addr.port;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(bound)));
    });
  });
}

async function waitForServerHealth(baseUrl: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "booting";
  while (Date.now() < deadline) {
    const probe = Bun.spawnSync(["curl", "-fsS", "--max-time", "1", `${baseUrl}/api/v1/health`], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (probe.exitCode === 0) return;
    lastStatus = probe.stderr.toString().trim() || `curl exit ${probe.exitCode}`;
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for isolated server on ${baseUrl} (${lastStatus})`);
}

export interface EphemeralClipperServer {
  readonly baseUrl: string;
  readonly rawToken: string;
  readonly preferredSpaceName: string;
  stop(): Promise<void>;
}

function waitForChildExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    let settled = false;
    const onExit = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.off("exit", onExit);
      resolveExit(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.off("exit", onExit);
      resolveExit(false);
    }, timeoutMs);
    timer.unref?.();
    proc.once("exit", onExit);
  });
}

async function terminateChildProcess(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill("SIGTERM");
  const graceful = await waitForChildExit(proc, 4000);
  if (!graceful && proc.exitCode === null) {
    proc.kill("SIGKILL");
    await waitForChildExit(proc, 2000);
  }
}

export async function startEphemeralClipperServer(
  repoRoot: string,
  locale: "en-US" | "zh-CN",
): Promise<EphemeralClipperServer> {
  const tempDir = mkdtempSync(join(tmpdir(), `inkade-clipper-cua-${locale}-`));
  let proc: ChildProcess | null = null;
  const cleanup = async (): Promise<void> => {
    if (proc) await terminateChildProcess(proc);
    rmSync(tempDir, { recursive: true, force: true });
  };

  try {
    const port = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    proc = spawn(
      process.execPath,
      ["run", resolve(repoRoot, "apps/server/src/index.ts")],
      {
        cwd: repoRoot,
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(port),
          INKADE_DB_PATH: join(tempDir, "inkade.db"),
          INKADE_DATA_DIR: join(tempDir, "data"),
          INKADE_LOCAL_AUTO_AUTH: "true",
          INKADE_ALLOW_SIGNUP: "false",
          INKADE_AUTH_SECRET: randomBytes(24).toString("hex"),
        },
      },
    );

    await waitForServerHealth(baseUrl);
    await seedShowcase({ baseUrl, workspacePath: repoRoot, locale });
    const tokRes = await fetch(`${baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: `clipper-cua-${locale}`,
        scope: {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: false,
        },
      }),
    });
    if (!tokRes.ok) throw new Error(`Token creation failed: HTTP ${tokRes.status}`);
    const tokJson = (await tokRes.json()) as { readonly rawToken?: string };
    if (!tokJson.rawToken?.startsWith("ink_")) throw new Error("Minted token missing rawToken");

    const spRes = await fetch(`${baseUrl}/api/v1/spaces`, {
      headers: { authorization: `Bearer ${tokJson.rawToken}` },
    });
    const spJson = (await spRes.json()) as {
      readonly spaces?: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
    };
    const matched = spJson.spaces?.find((s) => s.slug === "architecture") ?? spJson.spaces?.[0];
    return {
      baseUrl,
      rawToken: tokJson.rawToken,
      preferredSpaceName: matched?.name ?? "",
      stop: cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export async function createW3cHighlight(params: {
  readonly baseUrl: string;
  readonly rawToken: string;
  readonly docId: string;
  readonly quote: string;
  readonly prefixContext: string;
  readonly color: "amber" | "emerald";
  readonly bodyMarkdown: string;
}): Promise<void> {
  const res = await fetch(`${params.baseUrl}/api/v1/comments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${params.rawToken}`,
    },
    body: JSON.stringify({
      targetType: "document",
      targetId: params.docId,
      anchorKind: "text_quote",
      anchor: {
        quote: params.quote,
        prefixContext: params.prefixContext,
        suffixContext: "",
      },
      color: params.color,
      bodyMarkdown: params.bodyMarkdown,
    }),
  });
  if (!res.ok) {
    throw new Error(`Failed to create highlight (${res.status}): ${await res.text()}`);
  }
}

export function findElement(
  state: CuaWindowState,
  predicate: (el: CuaElement) => boolean,
  description: string,
): CuaElement {
  const found = (state.elements ?? []).find(predicate);
  if (!found) {
    throw new Error(`CUA element not found: ${description}`);
  }
  return found;
}

export function listChromeWindows(pid: number): readonly CuaWindowInfo[] {
  const res = runCua<{ readonly windows?: readonly CuaWindowInfo[] }>("list_windows", { pid });
  return res.windows ?? [];
}

export async function terminatePidGracefully(pid: number): Promise<void> {
  const isAlive = (): boolean =>
    Bun.spawnSync(["kill", "-0", String(pid)], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  if (!isAlive()) return;
  Bun.spawnSync(["kill", "-TERM", String(pid)], { stdout: "ignore", stderr: "ignore" });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!isAlive()) return;
    await Bun.sleep(100);
  }
  Bun.spawnSync(["kill", "-KILL", String(pid)], { stdout: "ignore", stderr: "ignore" });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!isAlive()) return;
    await Bun.sleep(100);
  }
}
