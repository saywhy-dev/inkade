import type {
  MigrationTargetPreflight,
  PurgePristineSeedsRequest,
  PurgePristineSeedsResult,
} from "@inkade/core";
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
      return transport.requestJson<MigrationTargetPreflight>("/api/v1/migration/target-preflight", {
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    },

    purgePristineSeeds(input, options) {
      return transport.requestJson<PurgePristineSeedsResult>(
        "/api/v1/migration/pristine-seeds/purge",
        {
          method: "POST",
          body: JSON.stringify(input),
          ...(options?.signal ? { signal: options.signal } : {}),
        },
      );
    },
  };
}
