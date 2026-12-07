import {
  InkadeError,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
} from "@inkade/core";
import type { SpaceRepo, SyncRepo } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import { isZeroSpaceScope, resolveSyncScopeFilter } from "./sync-pull-service.ts";

export interface SyncChecksumsServiceDeps {
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly cooldownMs?: number | undefined;
  readonly manualCooldownMs?: number | undefined;
  readonly maxConcurrent?: number | undefined;
  readonly now?: (() => number) | undefined;
}

const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
const DEFAULT_MANUAL_COOLDOWN_MS = 10 * 1000;
const DEFAULT_MAX_CONCURRENT = 2;
const MAX_TRACKED_CLIENTS = 10_000;

interface AutoScanCooldownRecord {
  readonly at: number;
  readonly syncEpoch: string;
}

/**
 * Low-memory bucketed checksum verifier backed by SQLite `sync_entity_checksums`
 * with stale fast-path bypass, separated automatic (15m) vs manual (10s) cooldowns,
 * zero-space fail-closed short-circuit, and bounded concurrency.
 */
export class SyncChecksumsService {
  private readonly cooldownMs: number;
  private readonly manualCooldownMs: number;
  private readonly maxConcurrent: number;
  private readonly now: () => number;
  private readonly lastAutoScanByClient = new Map<string, AutoScanCooldownRecord>();
  private readonly lastManualScanByClient = new Map<string, number>();
  private activeCount = 0;

  constructor(private readonly deps: SyncChecksumsServiceDeps) {
    this.cooldownMs = deps.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.manualCooldownMs =
      deps.manualCooldownMs ?? (this.cooldownMs === 0 ? 0 : DEFAULT_MANUAL_COOLDOWN_MS);
    this.maxConcurrent = deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.now = deps.now ?? (() => Date.now());
  }

  private pruneTimestampMap<T>(
    map: Map<string, T>,
    readRecordedAt: (value: T) => number,
    windowMs: number,
    currentNow: number,
  ): void {
    if (map.size < MAX_TRACKED_CLIENTS) return;
    for (const [key, entry] of map) {
      if (currentNow - readRecordedAt(entry) >= windowMs) {
        map.delete(key);
      }
    }
    if (map.size >= MAX_TRACKED_CLIENTS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }

  async computeChecksums(
    principal: Principal,
    req: SyncChecksumsRequest & { readonly manual?: boolean | undefined },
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
    const isManual = req.manual === true;

    const prevAuto = this.lastAutoScanByClient.get(clientKey);
    const prevManualAt = this.lastManualScanByClient.get(clientKey);

    if (isManual) {
      if (
        this.manualCooldownMs > 0 &&
        prevManualAt !== undefined &&
        currentNow - prevManualAt < this.manualCooldownMs
      ) {
        throw new InkadeError(
          "RATE_LIMITED",
          "Manual checksum verification is briefly rate limited; retry shortly",
        );
      }
    } else if (
      this.cooldownMs > 0 &&
      prevAuto !== undefined &&
      prevAuto.syncEpoch === state.syncEpoch &&
      currentNow - prevAuto.at < this.cooldownMs
    ) {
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
    if (isManual) {
      this.pruneTimestampMap(
        this.lastManualScanByClient,
        (at) => at,
        this.manualCooldownMs,
        currentNow,
      );
      this.lastManualScanByClient.set(clientKey, currentNow);
    } else {
      this.pruneTimestampMap(
        this.lastAutoScanByClient,
        (entry) => entry.at,
        this.cooldownMs,
        currentNow,
      );
      this.lastAutoScanByClient.set(clientKey, { at: currentNow, syncEpoch: state.syncEpoch });
    }

    try {
      const scopeFilter = await resolveSyncScopeFilter(this.deps.spaceRepo, principal);
      if (isZeroSpaceScope(scopeFilter)) {
        return {
          syncEpoch: state.syncEpoch,
          serverCurrentSeq: state.currentSeq,
          stale: false,
          buckets: [],
        };
      }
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
      if (isManual) {
        if (prevManualAt === undefined) {
          this.lastManualScanByClient.delete(clientKey);
        } else {
          this.lastManualScanByClient.set(clientKey, prevManualAt);
        }
      } else if (prevAuto === undefined) {
        this.lastAutoScanByClient.delete(clientKey);
      } else {
        this.lastAutoScanByClient.set(clientKey, prevAuto);
      }
      throw err;
    } finally {
      this.activeCount -= 1;
    }
  }
}
