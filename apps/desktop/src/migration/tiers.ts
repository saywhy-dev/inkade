import { emitProgress } from "./state.ts";
import type { DocumentPayloadPlan } from "./attachments.ts";
import type { MigrationContext, MigratedEntitiesBreakdown } from "./types.ts";
import { pushCoreEntityTiers } from "./tiers-core.ts";
import { pushDetailEntityTiers } from "./tiers-detail.ts";

const TOTAL_ENTITY_TIERS = 10;

export async function pushAllEntityTiers(
  ctx: MigrationContext,
  docPlan: DocumentPayloadPlan,
): Promise<MigratedEntitiesBreakdown> {
  let completedEntityTiers = 0;
  const advance = (label: string): void => {
    completedEntityTiers += 1;
    emitProgress(ctx.input.onProgress, {
      phase: "pushing_entities",
      done: completedEntityTiers,
      total: TOTAL_ENTITY_TIERS,
      currentItem: label,
    });
  };

  const core = await pushCoreEntityTiers(ctx, docPlan, advance);
  const detail = await pushDetailEntityTiers(ctx, docPlan, advance);
  return { ...core, ...detail };
}
