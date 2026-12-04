export type StorageDialect = "sqlite" | "postgres";

export interface TxObservabilityMetrics {
  readonly kind: "runInTx" | "runAtomic";
  readonly depth: number;
  readonly queuedMs: number;
  readonly txDurationMs: number;
  readonly outcome:
    | "committed"
    | "rolled_back"
    | "savepoint_released"
    | "savepoint_rolled_back";
}

/**
 * Coordinates atomic multi-step repository operations across narrow ports.
 */
export interface TransactionRunner {
  runInTx<T>(fn: () => Promise<T>): Promise<T>;
  runAtomic<T>(fn: () => T): Promise<T>;
}
