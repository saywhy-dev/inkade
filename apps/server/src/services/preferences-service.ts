import type { UserPreferencesPatch, UserPreferencesRecord } from "@inkade/core";
import type { PreferencesRepo } from "@inkade/db";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";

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
    this.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: null,
      actorType: principal.actorType,
      payload: {
        entity: "preferences",
        action: "updated",
        targetTokenId: principal.kind === "token" ? principal.tokenId : null,
        targetUserId: principal.kind === "user" ? principal.userId : null,
        meta: { updatedAt: updated.updatedAt },
      },
    });
    return updated;
  }
}
