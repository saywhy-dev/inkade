import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const ENTRYPOINT_PATH = resolve(REPO_ROOT, "deploy/docker-entrypoint.sh");

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface EntrypointRunOptions {
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly pathOverride?: string | undefined;
  readonly cgroupV2?: string | null | undefined;
  readonly cgroupV1?: string | null | undefined;
  readonly procMeminfo?: string | null | undefined;
}

interface EntrypointRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly execArgv: readonly string[] | null;
}

async function runEntrypoint(options: EntrypointRunOptions): Promise<EntrypointRunResult> {
  const root = mkdtempSync(join(tmpdir(), "inkade-entrypoint-"));
  tempRoots.push(root);
  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });

  const fakeBunPath = join(binDir, "bun");
  writeFileSync(
    fakeBunPath,
    '#!/bin/sh\nprintf "EXEC:bun\\0"\nfor arg in "$@"; do printf "%s\\0" "$arg"; done\n',
    "utf8",
  );
  chmodSync(fakeBunPath, 0o755);

  const missingV2 = join(root, "missing-v2");
  const missingV1 = join(root, "missing-v1");
  const missingMeminfo = join(root, "missing-meminfo");

  const v2Path = join(root, "cgroup-v2.memory.max");
  const v1Path = join(root, "cgroup-v1.memory.limit_in_bytes");
  const meminfoPath = join(root, "proc-meminfo");

  if (options.cgroupV2 !== undefined && options.cgroupV2 !== null) {
    writeFileSync(v2Path, options.cgroupV2, "utf8");
  }
  if (options.cgroupV1 !== undefined && options.cgroupV1 !== null) {
    writeFileSync(v1Path, options.cgroupV1, "utf8");
  }
  if (options.procMeminfo !== undefined && options.procMeminfo !== null) {
    writeFileSync(meminfoPath, options.procMeminfo, "utf8");
  }

  const childEnv: Record<string, string> = {
    PATH:
      options.pathOverride !== undefined
        ? `${binDir}${options.pathOverride ? `:${options.pathOverride}` : ""}`
        : `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    INKADE_CGROUP_V2_MEMORY_MAX_PATH:
      options.cgroupV2 !== undefined && options.cgroupV2 !== null ? v2Path : missingV2,
    INKADE_CGROUP_V1_MEMORY_LIMIT_PATH:
      options.cgroupV1 !== undefined && options.cgroupV1 !== null ? v1Path : missingV1,
    INKADE_PROC_MEMINFO_PATH:
      options.procMeminfo !== undefined && options.procMeminfo !== null
        ? meminfoPath
        : missingMeminfo,
  };

  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }

  const stdoutPath = join(root, "stdout.bin");
  const stderrPath = join(root, "stderr.txt");
  // Redirect stdio to files so parallel runs with JSDOM tests never hit Bun pipe truncation.
  const proc = Bun.spawnSync(["/bin/sh", ENTRYPOINT_PATH, ...options.args], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdout: Bun.file(stdoutPath),
    stderr: Bun.file(stderrPath),
  });

  const stdoutBuf = await Bun.file(stdoutPath).text();
  const stderr = await Bun.file(stderrPath).text();
  let execArgv: readonly string[] | null = null;
  if (stdoutBuf.startsWith("EXEC:bun\0")) {
    const parts = stdoutBuf.split("\0");
    if (parts[parts.length - 1] === "") parts.pop();
    execArgv = parts.slice(1);
  }

  return {
    exitCode: proc.exitCode,
    stdout: stdoutBuf,
    stderr,
    execArgv,
  };
}

describe("deploy/docker-entrypoint.sh passthrough & memory profile matrix", () => {
  test("is executable (0755) and starts with a POSIX /bin/sh shebang", () => {
    const mode = statSync(ENTRYPOINT_PATH).mode & 0o777;
    expect(mode).toBe(0o755);
  });

  test("fails cleanly when invoked with zero arguments", async () => {
    const res = await runEntrypoint({ args: [] });
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("command required");
  });

  test("explicit micro / MICRO inserts --smol, while standard / large / invalid pass through unchanged", async () => {
    for (const profile of ["micro", "MICRO", "  micro  "]) {
      const res = await runEntrypoint({
        args: ["bun", "apps/server/dist/index.js"],
        env: { INKADE_MEMORY_PROFILE: profile },
        cgroupV2: "8589934592\n",
      });
      expect(res.exitCode).toBe(0);
      expect(res.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);
    }

    for (const profile of ["standard", "STANDARD", "large"]) {
      const res = await runEntrypoint({
        args: ["bun", "apps/server/dist/index.js"],
        env: { INKADE_MEMORY_PROFILE: profile },
        cgroupV2: "1073741824\n",
      });
      expect(res.exitCode).toBe(0);
      expect(res.execArgv).toEqual(["apps/server/dist/index.js"]);
    }

    // Invalid INKADE_MEMORY_PROFILE passes straight through so Bun fails closed itself.
    const bogus = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "bogus" },
      cgroupV2: "1073741824\n",
    });
    expect(bogus.exitCode).toBe(0);
    expect(bogus.execArgv).toEqual(["apps/server/dist/index.js"]);
  });

  test("auto detects cgroup v2 -> cgroup v1 -> /proc/meminfo -> micro fallback without 32-bit overflow", async () => {
    const v2Micro = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: "1073741824\n",
      cgroupV1: "8589934592\n",
    });
    expect(v2Micro.exitCode).toBe(0);
    expect(v2Micro.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    // Exact 1536 MiB threshold selects micro; 1536 MiB + 1 byte and 2 GiB (2^31) select standard.
    const v2BoundaryMicro = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: "1610612736\n",
    });
    expect(v2BoundaryMicro.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    const v2BoundaryStandard = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: "1610612737\n",
    });
    expect(v2BoundaryStandard.execArgv).toEqual(["apps/server/dist/index.js"]);

    const v2TwoGib = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: "2147483648\n",
      cgroupV1: "1073741824\n",
    });
    expect(v2TwoGib.exitCode).toBe(0);
    expect(v2TwoGib.execArgv).toEqual(["apps/server/dist/index.js"]);

    const v2MaxToV1Micro = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: "max\n",
      cgroupV1: "1073741824\n",
    });
    expect(v2MaxToV1Micro.exitCode).toBe(0);
    expect(v2MaxToV1Micro.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    const v1SentinelToMeminfoTwoGib = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: null,
      cgroupV1: "9223372036854771712\n",
      procMeminfo: "MemTotal:       2097152 kB\nMemFree:         512000 kB\n",
    });
    expect(v1SentinelToMeminfoTwoGib.exitCode).toBe(0);
    expect(v1SentinelToMeminfoTwoGib.execArgv).toEqual(["apps/server/dist/index.js"]);

    const v1SentinelToMeminfoOneGib = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      cgroupV2: "max\n",
      cgroupV1: "9223372036854771712\n",
      procMeminfo: "MemTotal:       1048576 kB\nMemFree:         256000 kB\n",
    });
    expect(v1SentinelToMeminfoOneGib.exitCode).toBe(0);
    expect(v1SentinelToMeminfoOneGib.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    // Unreadable / missing limits conservatively fall back to micro (aligns with memory-profile.ts).
    const fallbackMicro = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      cgroupV2: null,
      cgroupV1: null,
      procMeminfo: null,
    });
    expect(fallbackMicro.exitCode).toBe(0);
    expect(fallbackMicro.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);
  });

  test("preserves existing --smol, inkade-worker command contract, argument quoting, and non-bun commands", async () => {
    const alreadySmol = await runEntrypoint({
      args: ["bun", "--smol", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(alreadySmol.exitCode).toBe(0);
    expect(alreadySmol.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    const scriptSmolArg = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js", "--smol"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(scriptSmolArg.exitCode).toBe(0);
    expect(scriptSmolArg.execArgv).toEqual(["--smol", "apps/server/dist/index.js", "--smol"]);

    const runScriptSmolArg = await runEntrypoint({
      args: ["bun", "run", "apps/server/dist/index.js", "--smol"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(runScriptSmolArg.exitCode).toBe(0);
    expect(runScriptSmolArg.execArgv).toEqual(["--smol", "run", "apps/server/dist/index.js", "--smol"]);

    const doubleDashSmolArg = await runEntrypoint({
      args: ["bun", "--", "apps/server/dist/index.js", "--smol"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(doubleDashSmolArg.exitCode).toBe(0);
    expect(doubleDashSmolArg.execArgv).toEqual(["--smol", "--", "apps/server/dist/index.js", "--smol"]);

    const runSmolRuntimeFlag = await runEntrypoint({
      args: ["bun", "run", "--smol", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(runSmolRuntimeFlag.exitCode).toBe(0);
    expect(runSmolRuntimeFlag.execArgv).toEqual(["run", "--smol", "apps/server/dist/index.js"]);

    const workerMicro = await runEntrypoint({
      args: ["bun", "apps/server/dist/worker.js"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(workerMicro.exitCode).toBe(0);
    expect(workerMicro.execArgv).toEqual(["--smol", "apps/server/dist/worker.js"]);

    const workerStandard = await runEntrypoint({
      args: ["bun", "apps/server/dist/worker.js"],
      env: { INKADE_MEMORY_PROFILE: "standard" },
    });
    expect(workerStandard.exitCode).toBe(0);
    expect(workerStandard.execArgv).toEqual(["apps/server/dist/worker.js"]);

    const quotedArgs = await runEntrypoint({
      args: ["bun", "run", "--flag", "arg with spaces"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(quotedArgs.exitCode).toBe(0);
    expect(quotedArgs.execArgv).toEqual(["--smol", "run", "--flag", "arg with spaces"]);

    const nonBun = await runEntrypoint({
      args: ["/bin/echo", "hello", "--smol-not-added"],
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(nonBun.exitCode).toBe(0);
    expect(nonBun.execArgv).toBeNull();
    expect(nonBun.stdout.trim()).toBe("hello --smol-not-added");
  });

  test("operates identically without awk (minimal PATH) and keeps exact 64-bit integer comparisons", async () => {
    const standardNoAwk = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "standard" },
      pathOverride: "",
      cgroupV2: "8589934592\n",
      procMeminfo: "MemTotal: 2097152 kB\n",
    });
    expect(standardNoAwk.exitCode).toBe(0);
    expect(standardNoAwk.stderr).toBe("");
    expect(standardNoAwk.execArgv).toEqual(["apps/server/dist/index.js"]);

    const bogusNoAwk = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "bogus" },
      pathOverride: "",
      cgroupV2: "1073741824\n",
    });
    expect(bogusNoAwk.exitCode).toBe(0);
    expect(bogusNoAwk.stderr).toBe("");
    expect(bogusNoAwk.execArgv).toEqual(["apps/server/dist/index.js"]);

    const autoMicroNoAwk = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      pathOverride: "",
      cgroupV2: "00001610612736\n",
    });
    expect(autoMicroNoAwk.exitCode).toBe(0);
    expect(autoMicroNoAwk.stderr).toBe("");
    expect(autoMicroNoAwk.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    const autoStandardNoAwk = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      pathOverride: "",
      cgroupV2: "00001610612737\n",
    });
    expect(autoStandardNoAwk.exitCode).toBe(0);
    expect(autoStandardNoAwk.stderr).toBe("");
    expect(autoStandardNoAwk.execArgv).toEqual(["apps/server/dist/index.js"]);

    // Exact 1 PiB (16 digits) is treated as unlimited and falls back to /proc/meminfo; 1 PiB - 1 is kept.
    const onePibUnlimitedNoAwk = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      pathOverride: "",
      cgroupV2: "1125899906842624\n",
      procMeminfo: "MemTotal: 1048576 kB\n",
    });
    expect(onePibUnlimitedNoAwk.exitCode).toBe(0);
    expect(onePibUnlimitedNoAwk.stderr).toBe("");
    expect(onePibUnlimitedNoAwk.execArgv).toEqual(["--smol", "apps/server/dist/index.js"]);

    const belowOnePibNoAwk = await runEntrypoint({
      args: ["bun", "apps/server/dist/index.js"],
      env: { INKADE_MEMORY_PROFILE: "auto" },
      pathOverride: "",
      cgroupV2: "1125899906842623\n",
      procMeminfo: "MemTotal: 1048576 kB\n",
    });
    expect(belowOnePibNoAwk.exitCode).toBe(0);
    expect(belowOnePibNoAwk.stderr).toBe("");
    expect(belowOnePibNoAwk.execArgv).toEqual(["apps/server/dist/index.js"]);
  });
});
