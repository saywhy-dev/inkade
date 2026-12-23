import {
  AUDIT_PRINCIPAL_KINDS,
  cloneDefaultUserPreferences,
  createEntityChangedPayload,
  mergeUserPreferences,
  parseUserPreferences,
  type UserPreferencesPatch,
  type UserPreferencesRecord,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import { resolvePrincipalActorKey } from "./scope-guard.ts";

function normalizePreferencesRecord(record: UserPreferencesRecord): UserPreferencesRecord {
  const sanitized = parseUserPreferences(record.preferences);
  return {
    ...record,
    preferences: mergeUserPreferences(cloneDefaultUserPreferences(), sanitized),
  };
}

export class PreferencesService {
  constructor(
    private readonly kernel: Pick<InkadeDbKernel, "workspaceAuth">,
    private readonly sseHub: SseHub,
  ) {}

  async getPreferences(principal: Principal): Promise<UserPreferencesRecord> {
    const principalKey = resolvePrincipalActorKey(principal);
    const record = await this.kernel.workspaceAuth.getUserPreferences(principal.workspaceId, principalKey);
    return normalizePreferencesRecord(record);
  }

  async updatePreferences(
    principal: Principal,
    patch: UserPreferencesPatch,
    ctx?: ExecutionContext,
  ): Promise<UserPreferencesRecord> {
    const principalKey = resolvePrincipalActorKey(principal);
    const updated = normalizePreferencesRecord(
      await this.kernel.workspaceAuth.upsertUserPreferences(
        principal.workspaceId,
        principalKey,
        patch,
      ),
    );
    if (ctx?.suppressSse) return updated;
    const publish = (): void => {
      this.sseHub.publish({
        type: "entity.changed",
        workspaceId: principal.workspaceId,
        spaceId: null,
        actorType: principal.actorType,
        payload: createEntityChangedPayload({
          entity: "preferences",
          action: "updated",
          targetTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
          targetUserId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null,
          meta: { updatedAt: updated.updatedAt },
        }),
      });
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return updated;
    }
    publish();
    return updated;
  }
}
