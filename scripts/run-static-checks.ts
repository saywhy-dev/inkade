import { reportAndExitIfFailed, runParallelSteps } from "./lib/exec-parallel.ts";

const startedAt = performance.now();
const results = await runParallelSteps([
  { label: "check:licenses", cmd: ["bun", "run", "check:licenses"] },
  { label: "check:privacy-hygiene", cmd: ["bun", "run", "check:privacy-hygiene"] },
  { label: "check:version-parity", cmd: ["bun", "run", "check:version-parity"] },
  { label: "check:i18n", cmd: ["bun", "run", "check:i18n"] },
  { label: "check:motion", cmd: ["bun", "run", "check:motion"] },
  { label: "check:css-tokens", cmd: ["bun", "run", "check:css-tokens"] },
  { label: "check:icons", cmd: ["bun", "run", "check:icons"] },
  { label: "check:test-hygiene", cmd: ["bun", "run", "check:test-hygiene"] },
  { label: "check:mcp-ssot", cmd: ["bun", "run", "check:mcp-ssot"] },
  { label: "check:knip", cmd: ["bun", "run", "check:knip"] },
  { label: "check:deps", cmd: ["bun", "run", "check:deps"] },
  { label: "check:health:strict", cmd: ["bun", "run", "check:health:strict"] },
  { label: "check:artifacts", cmd: ["bun", "run", "check:artifacts"] },
  { label: "check:orphans", cmd: ["bun", "run", "check:orphans"] },
  { label: "check:fts-schema", cmd: ["bun", "run", "check:fts-schema"] },
  { label: "check:ratchet-lock", cmd: ["bun", "run", "check:ratchet-lock"] },
]);

const totalSec = ((performance.now() - startedAt) / 1000).toFixed(2);
reportAndExitIfFailed(results, `[check:static] all ${results.length} static gates completed in ${totalSec}s`);
