import type { UserPreferencesPatch, UserPreferencesRecord } from "@inkade/core";
import type { PreferencesRepo } from "@inkade/db";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";

export function resolvePreferencePrincipalKey(principal: Principal): string {
  if (principal.kind === "user") {
    return `user:${principal.userId}`;
  }
  return `token:${principal.tokenId}`;
}

export class PreferencesService {
  constructor(
    private readonly preferencesRepo: PreferencesRepo,
    private readonly sseHub: SseHub,
  ) {}

  async getPreferences(principal: Principal): Promise<UserPreferencesRecord> {
    const principalKey = resolvePreferencePrincipalKey(principal);
    return this.preferencesRepo.getUserPreferences(principal.workspaceId, principalKey);
  }

  async updatePreferences(
    principal: Principal,
    patch: UserPreferencesPatch,
  ): Promise<UserPreferencesRecord> {
    const principalKey = resolvePreferencePrincipalKey(principal);
    const updated = await this.preferencesRepo.upsertUserPreferences(
      principal.workspaceId,
      principalKey,
      patch,
    );
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "preferences",
      action: "updated",
      entityId: principalKey,
      meta: { updatedAt: updated.updatedAt },
    });
    return updated;
  }
}
