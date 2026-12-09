const DECIMAL_BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;
const BINARY_BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;

export interface FormatBytesOptions {
  readonly binary?: boolean | undefined;
  readonly decimals?: number | undefined;
}

/**
 * Formats a byte count into a human-readable string (`KB`/`MB`/`GB` or `KiB`/`MiB`/`GiB`).
 */
export function formatBytes(bytes: number, options?: FormatBytesOptions): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  const binary = options?.binary === true;
  const base = binary ? 1024 : 1000;
  const units = binary ? BINARY_BYTE_UNITS : DECIMAL_BYTE_UNITS;

  if (bytes < base) {
    return `${Math.round(bytes)} B`;
  }

  const unitIndex = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(base)),
  );
  const scaled = bytes / base ** unitIndex;
  const decimals =
    options?.decimals !== undefined
      ? Math.max(0, Math.min(6, Math.trunc(options.decimals)))
      : unitIndex === 1
        ? 1
        : 2;

  return `${scaled.toFixed(decimals)} ${units[unitIndex] ?? "B"}`;
}

/**
 * Formats a millisecond duration concisely (`420ms`, `1.4s`, `1m 20s`, `1h 5m`).
 */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "0ms";
  }

  const safeMs = Math.round(ms);
  if (safeMs < 1000) {
    return `${safeMs}ms`;
  }
  if (safeMs < 60_000) {
    return `${(safeMs / 1000).toFixed(1)}s`;
  }

  const totalSeconds = Math.round(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export interface FormatClockSecondsOptions {
  readonly forceHours?: boolean | undefined;
}

/**
 * Formats elapsed seconds into `MM:SS` (or `HH:MM:SS` when >= 1 hour or `forceHours` is set).
 */
export function formatClockSeconds(
  totalSeconds: number,
  options?: FormatClockSecondsOptions,
): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0 || options?.forceHours === true) {
    return `${String(hours).padStart(2, "0")}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}
