import { reportAndExitIfFailed, runParallelSteps } from "./lib/exec-parallel.ts";

const startedAt = performance.now();
const results = await runParallelSteps([
  { label: "workspaces", cmd: ["bun", "run", "--filter", "*", "typecheck"] },
  { label: "scripts", cmd: ["bunx", "tsc", "-p", "tsconfig.scripts.json", "--noEmit"] },
  { label: "e2e", cmd: ["bunx", "tsc", "-p", "tsconfig.e2e.json", "--noEmit"] },
  { label: "server-verify", cmd: ["bunx", "tsc", "-p", "apps/server/tsconfig.verify.json", "--noEmit"] },
]);

const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
reportAndExitIfFailed(results, `[typecheck] completed in ${totalSec}s`);
