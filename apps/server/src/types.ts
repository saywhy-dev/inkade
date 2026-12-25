import type { Database } from "bun:sqlite";
import type { ApiTokenId, TokenScope, UserId, WorkspaceId, WorkspaceRole } from "@inkade/core";
import type { InkadeSqliteDb, SeedMode, SqliteDatabaseBundle } from "@inkade/db";
import type { ExecutionContext } from "./application/execution-context.ts";
import type { DnsResolver, FetchFn } from "./lib/ssrf-fetch.ts";
import type { BriefingServiceTransport } from "./services/briefing-service.ts";
import type { BlobObjectStore } from "./services/blob/object-store.ts";
import type { WorkerMode } from "./services/worker/worker-mode.ts";
import type { EmbeddingFetchFn, EmbeddingProvider } from "./services/semantic-search-service.ts";

export type Principal =
  | {
      readonly kind: "token";
      readonly tokenId: ApiTokenId;
      readonly tokenName: string;
      readonly workspaceId: WorkspaceId;
      readonly scope: TokenScope;
      readonly actorType: "agent";
      readonly actorId: ApiTokenId;
    }
  | {
      readonly kind: "user";
      readonly userId: UserId;
      readonly workspaceId: WorkspaceId;
      readonly workspaceRole: WorkspaceRole;
      readonly scope: TokenScope;
      readonly actorType: "human";
      readonly actorId: UserId;
    };

export interface AppVariables {
  principal: Principal;
  workspaceId: WorkspaceId;
  execCtx: ExecutionContext;
  embedSessionId?: string | null | undefined;
  authSessionId?: string | null | undefined;
  authUserEmail?: string | null | undefined;
}

export interface InkadeAppEnv {
  Variables: AppVariables;
}

export interface CreateInkadeAppOptions {
  readonly dbPath?: string | undefined;
  readonly dbBundle?: SqliteDatabaseBundle | undefined;
  readonly dataDir?: string | undefined;
  /** Optional sync staging root override (defaults to `INKADE_SYNC_STAGING_DIR` or `<dataDir>/sync-staging`). */
  readonly syncStagingDir?: string | undefined;
  /** Optional blob store override; production composes local or S3 from the validated env config. */
  readonly blobStore?: BlobObjectStore | undefined;
  readonly localAutoAuth?: boolean | undefined;
  readonly allowSignup?: boolean | undefined;
  readonly authSecret?: string | undefined;
  readonly baseURL?: string | undefined;
  readonly trustedOrigins?: readonly string[] | undefined;
  readonly corsOrigins?: readonly string[] | undefined;
  readonly webDistDir?: string | undefined;
  readonly basePath?: string | undefined;
  readonly frameAncestors?: string | undefined;
  readonly defaultWorkspaceId?: WorkspaceId | undefined;
  /** `structure_only` honours `INKADE_SKIP_SEED=true`: workspace shell but no example documents. */
  readonly seedMode?: SeedMode | undefined;
  /** Trust `X-Forwarded-For` / `X-Real-IP` for rate limiting. Defaults to env `INKADE_TRUST_PROXY=true`. */
  readonly trustProxy?: boolean | undefined;
  readonly clipperResolveDns?: DnsResolver | undefined;
  readonly clipperFetch?: FetchFn | undefined;
  readonly calendarResolveDns?: DnsResolver | undefined;
  readonly calendarFetch?: FetchFn | undefined;
  readonly embeddingProvider?: EmbeddingProvider | undefined;
  readonly embeddingFetch?: EmbeddingFetchFn | undefined;
  readonly enableBriefingScheduler?: boolean | undefined;
  readonly briefingTransport?: BriefingServiceTransport | undefined;
  /** Poll enabled workspace ICS subscriptions in the background (default: off; prod entry enables it). */
  readonly enableCalendarRefreshScheduler?: boolean | undefined;
  /** Background ICS poll cadence in ms (default 15 minutes, env `INKADE_CALENDAR_REFRESH_INTERVAL_MS`). */
  readonly calendarRefreshIntervalMs?: number | undefined;
  /** Draft upload lease granted to every attachment upload (defaults to 30 minutes). */
  readonly attachmentDraftLeaseTtlMs?: number | undefined;
  readonly appOrigin?: string | undefined;
  readonly sandboxOrigin?: string | undefined;
  readonly sandboxSameSite?: boolean | undefined;
  readonly sandboxAllowedNetworkOrigins?: readonly string[] | undefined;
  readonly useInlineMigrations?: boolean | undefined;
  readonly backupBeforeMigration?: boolean | undefined;
  readonly sidecarSecret?: string | undefined;
  readonly onShutdownRequest?: (() => void) | undefined;
  /** Compute-plane mode override (defaults to `INKADE_WORKER_MODE`, i.e. `embedded`). */
  readonly workerMode?: WorkerMode | undefined;
  /**
   * `/internal/worker/*` bearer secret override (defaults to `INKADE_WORKER_SECRET`). `null`
   * explicitly disables the surface (`404` on every endpoint) without consulting the environment;
   * the desktop sidecar uses it so an exported host variable can never open the worker ingress.
   */
  readonly workerSecret?: string | null | undefined;
  /** Optional total compute concurrency cap derived from `MemoryProfile`. */
  readonly maxConcurrentComputeTotal?: number | undefined;
  /** Optional background/export compute concurrency cap derived from `MemoryProfile`. */
  readonly maxConcurrentBackgroundCompute?: number | undefined;
  /** Optional interactive compute slot reservation derived from `MemoryProfile`. */
  readonly reservedInteractiveComputeSlots?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ServerStorageContext {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
}
