import type { UserPreferencesPatch, UserPreferencesRecord } from "@inkade/core";
import {
  GET_PREFERENCES_ENDPOINT,
  PATCH_PREFERENCES_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface PreferencesResource {
  get(): Promise<UserPreferencesRecord>;
  update(patch: UserPreferencesPatch): Promise<UserPreferencesRecord>;
}

export function createPreferencesResource(transport: InkadeHttpTransport): PreferencesResource {
  return {
    get: () => transport.requestContract(GET_PREFERENCES_ENDPOINT, {}),
    update: (patch) =>
      transport.requestContract(PATCH_PREFERENCES_ENDPOINT, { body: patch }),
  };
}
