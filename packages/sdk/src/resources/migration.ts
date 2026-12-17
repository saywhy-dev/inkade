import type {
  MigrationTargetPreflight,
  PurgePristineSeedsRequest,
  PurgePristineSeedsResult,
} from "@inkade/core";
import {
  GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT,
  POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface MigrationRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface MigrationResource {
  preflight(options?: MigrationRequestOptions): Promise<MigrationTargetPreflight>;
  purgePristineSeeds(
    input: PurgePristineSeedsRequest,
    options?: MigrationRequestOptions,
  ): Promise<PurgePristineSeedsResult>;
}

export function createMigrationResource(transport: InkadeHttpTransport): MigrationResource {
  return {
    preflight(options) {
      return transport.requestContract(
        GET_MIGRATION_TARGET_PREFLIGHT_ENDPOINT,
        {},
        options?.signal ? { signal: options.signal } : undefined,
      );
    },

    purgePristineSeeds(input, options) {
      return transport.requestContract(
        POST_MIGRATION_PURGE_PRISTINE_SEEDS_ENDPOINT,
        { body: input },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
  };
}
