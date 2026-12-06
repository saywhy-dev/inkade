import {
  InkadeError,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
} from "@inkade/core";
import type { SpaceRepo, SyncRepo } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import { resolveSyncScopeFilter } from "./sync-pull-service.ts";

export interface SyncChecksumsServiceDeps {
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly cooldownMs?: number | undefined;
  readonly maxConcurrent?: number | undefined;
  readonly now?: (() => number) | undefined;
}

const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
const DEFAULT_MAX_CONCURRENT = 2;
const MAX_TRACKED_CLIENTS = 10_000;

/**
 * Low-memory bucketed checksum verifier backed by SQLite `sync_entity_checksums`
 * with stale fast-path bypass, per-client cooldown, and bounded concurrency.
 */
export class SyncChecksumsService {
  private readonly cooldownMs: number;
  private readonly maxConcurrent: number;
  private readonly now: () => number;
  private readonly lastScanByClient = new Map<string, number>();
  private activeCount = 0;

  constructor(private readonly deps: SyncChecksumsServiceDeps) {
    this.cooldownMs = deps.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.maxConcurrent = deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.now = deps.now ?? (() => Date.now());
  }

  private pruneCooldownCache(currentNow: number): void {
    if (this.lastScanByClient.size < MAX_TRACKED_CLIENTS) return;
    for (const [key, recordedAt] of this.lastScanByClient) {
      if (currentNow - recordedAt >= this.cooldownMs) {
        this.lastScanByClient.delete(key);
      }
    }
    if (this.lastScanByClient.size >= MAX_TRACKED_CLIENTS) {
      const oldestKey = this.lastScanByClient.keys().next().value;
      if (oldestKey !== undefined) this.lastScanByClient.delete(oldestKey);
    }
  }

  async computeChecksums(
    principal: Principal,
    req: SyncChecksumsRequest,
  ): Promise<SyncChecksumsResponse> {
    const state = await this.deps.syncRepo.ensureWorkspaceState(principal.workspaceId);

    // Stale clients short-circuit without triggering a scan or consuming cooldown quota.
    if (state.syncEpoch !== req.syncEpoch || state.currentSeq !== req.clientSyncSeq) {
      return {
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        stale: true,
        buckets: [],
      };
    }

    const currentNow = this.now();
    const clientKey = `${principal.workspaceId}\0${resolvePrincipalActorKey(principal)}\0${req.clientId}`;
    const prevScanAt = this.lastScanByClient.get(clientKey);
    if (this.cooldownMs > 0 && prevScanAt !== undefined && currentNow - prevScanAt < this.cooldownMs) {
      throw new InkadeError(
        "RATE_LIMITED",
        "Checksum verification is on per-client cooldown; retry later",
      );
    }

    if (this.activeCount >= this.maxConcurrent) {
      throw new InkadeError(
        "RATE_LIMITED",
        "Too many concurrent checksum scans in progress; retry later",
      );
    }

    this.activeCount += 1;
    this.pruneCooldownCache(currentNow);
    this.lastScanByClient.set(clientKey, currentNow);

    try {
      const scopeFilter = await resolveSyncScopeFilter(this.deps.spaceRepo, principal);
      const buckets = await this.deps.syncRepo.computeScopedChecksumBuckets(
        principal.workspaceId,
        scopeFilter,
        req.entityTypes,
      );
      return {
        syncEpoch: state.syncEpoch,
        serverCurrentSeq: state.currentSeq,
        stale: false,
        buckets,
      };
    } catch (err) {
      // Restore prior cooldown state on unexpected scan failures so transient errors do not lock clients out.
      if (prevScanAt === undefined) {
        this.lastScanByClient.delete(clientKey);
      } else {
        this.lastScanByClient.set(clientKey, prevScanAt);
      }
      throw err;
    } finally {
      this.activeCount -= 1;
    }
  }
}
