import {
  configureTokenCountingMode,
  getTokenCountingMode,
  verifyBpeCodecResolvable,
  type TokenCountingMode,
} from "@inkade/core";

export const TOKEN_COUNTING_MODE_ENV_KEY = "INKADE_TOKEN_COUNTING_MODE";
const TOKEN_COUNTING_MODES = ["estimate", "bpe"] as const;

export interface TokenCountingConfigLogger {
  readonly warn?: (obj: unknown, message?: string) => void;
}

export interface ConfigureServerTokenCountingOptions {
  /** Injectable runtime URL for tests; defaults to this module's `import.meta.url`. */
  readonly runtimeUrl?: string | undefined;
  /** Injectable resolvability check for tests; defaults to `verifyBpeCodecResolvable`. */
  readonly verifyResolvable?: (() => boolean) | undefined;
}

/**
 * Detects a compiled Bun single-binary runtime (e.g. `$bunfs`) that has no external
 * `node_modules` available for `gpt-tokenizer`.
 */
export function isCompiledBinaryRuntime(runtimeUrl: string = import.meta.url): boolean {
  return runtimeUrl.includes("$bunfs") || runtimeUrl.includes("~BUN");
}

/**
 * Parses `INKADE_TOKEN_COUNTING_MODE` (`estimate` | `bpe`, default `estimate`).
 * Invalid values fail closed with an explicit error.
 */
export function resolveTokenCountingModeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): TokenCountingMode {
  const raw = env[TOKEN_COUNTING_MODE_ENV_KEY];
  if (raw === undefined) return "estimate";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "") return "estimate";
  if (normalized === "estimate" || normalized === "bpe") return normalized;
  throw new Error(
    `Invalid ${TOKEN_COUNTING_MODE_ENV_KEY} "${raw}"; expected one of ${TOKEN_COUNTING_MODES.join(", ")}`,
  );
}

function emitWarning(logger: TokenCountingConfigLogger | undefined, obj: unknown, message: string): void {
  if (logger?.warn) {
    logger.warn(obj, message);
    return;
  }
  console.warn(message, obj);
}

/**
 * Applies server token counting configuration from env:
 * - `estimate` (default): activates the zero-vocabulary calibrated estimator.
 * - `bpe`: verifies `gpt-tokenizer` resolvability without loading the vocabulary; the codec is
 *   lazily loaded on the first real count/truncation call.
 *
 * In a compiled single-binary runtime (`$bunfs`) with no external `node_modules`, selecting
 * `bpe` logs a clear warning and safely falls back to `estimate` instead of crashing desktop.
 * In a regular runtime where `bpe` is unresolvable, startup fails closed with diagnostics.
 */
export function configureServerTokenCountingFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  logger?: TokenCountingConfigLogger,
  options?: ConfigureServerTokenCountingOptions,
): TokenCountingMode {
  const requested = resolveTokenCountingModeFromEnv(env);
  if (requested === "estimate") {
    configureTokenCountingMode("estimate");
    return getTokenCountingMode();
  }

  const runtimeUrl = options?.runtimeUrl ?? import.meta.url;
  const checkResolvable = options?.verifyResolvable ?? verifyBpeCodecResolvable;
  const compiled = isCompiledBinaryRuntime(runtimeUrl);
  if (compiled && !checkResolvable()) {
    emitWarning(
      logger,
      { requested, active: "estimate", runtimeUrl },
      `${TOKEN_COUNTING_MODE_ENV_KEY}="bpe" is unavailable in compiled single-binary runtime (no external node_modules); falling back to "estimate". Set ${TOKEN_COUNTING_MODE_ENV_KEY}="estimate" or ship external gpt-tokenizer to silence this warning.`,
    );
    configureTokenCountingMode("estimate");
    return getTokenCountingMode();
  }
  if (!compiled && !checkResolvable()) {
    throw new Error(
      `${TOKEN_COUNTING_MODE_ENV_KEY}="bpe" requires "gpt-tokenizer/encoding/cl100k_base" to be resolvable at startup, but it was not found from this runtime (install dependencies or set ${TOKEN_COUNTING_MODE_ENV_KEY}="estimate").`,
    );
  }
  try {
    configureTokenCountingMode("bpe");
  } catch (err) {
    throw new Error(
      `${TOKEN_COUNTING_MODE_ENV_KEY}="bpe" could not be activated because "gpt-tokenizer/encoding/cl100k_base" is unresolvable; install dependencies or set ${TOKEN_COUNTING_MODE_ENV_KEY}="estimate".`,
      { cause: err },
    );
  }
  return getTokenCountingMode();
}
