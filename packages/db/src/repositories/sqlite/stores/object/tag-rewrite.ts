import { eq } from "drizzle-orm";
import {
  asSavedViewId,
  canonicalFilterRuleSchema,
  mapMarkdownOutsideCode,
  normalizeFilterRules,
  normalizeTagKey,
  type CanonicalFilterRule,
  type SavedViewId,
  type SpaceId,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { agentBriefingJobs, apiTokens, contextPacks, ingestWebhooks, savedViews } from "../../../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../sync-audit/types.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";

const INLINE_TAG_RE = /(^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/g;

/**
 * Rewrites or removes inline `#tag` tokens outside fenced and inline code blocks.
 */
export function rewriteInlineTagInMarkdown(markdown: string, sourceTag: string, targetTag: string | null): string {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!markdown || !sourceKey || !markdown.includes("#") || !markdown.toLowerCase().includes(sourceKey)) return markdown;
  let changed = false;
  const rewritten = mapMarkdownOutsideCode(markdown, (chunk) => {
    if (!chunk.toLowerCase().includes(`#${sourceKey}`)) return chunk;
    INLINE_TAG_RE.lastIndex = 0;
    return chunk.replace(INLINE_TAG_RE, (whole, prefix: string, tagName: string) => {
      if (normalizeTagKey(tagName) !== sourceKey) return whole;
      changed = true;
      if (targetTag !== null) return `${prefix}#${targetTag}`;
      return prefix === " " || prefix === "\t" ? "" : prefix;
    });
  });
  if (!changed) return markdown;
  if (targetTag === null) {
    return rewritten
      .replace(/^ +(?=[^\s])/gm, (spaces, offset) => (offset === 0 || rewritten[offset - 1] === "\n" ? spaces : " "))
      .replace(/^[ \t]+$/gm, "");
  }
  return rewritten;
}

function rewriteTagArray(
  items: readonly unknown[],
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly nextTags: string[] } {
  const sourceKey = normalizeTagKey(sourceTag);
  const targetKey = targetTag === null ? null : normalizeTagKey(targetTag);
  if (!sourceKey) return { changed: false, nextTags: items.filter((i): i is string => typeof i === "string") };
  let changed = false;
  const seenKeys = new Set<string>();
  const nextTags: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const itemKey = normalizeTagKey(item);
    if (itemKey === sourceKey) {
      if (targetTag !== null && targetKey !== null) {
        if (item !== targetTag) changed = true;
        if (!seenKeys.has(targetKey)) {
          seenKeys.add(targetKey);
          nextTags.push(targetTag);
        } else {
          changed = true;
        }
      } else {
        changed = true;
      }
    } else if (itemKey && !seenKeys.has(itemKey)) {
      seenKeys.add(itemKey);
      nextTags.push(item);
    } else {
      changed = true;
    }
  }
  return { changed, nextTags };
}

function rewriteRulesArray(
  rawRules: unknown,
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly rules: CanonicalFilterRule[] | undefined } {
  if (!Array.isArray(rawRules)) return { changed: false, rules: undefined };
  let changed = false;
  const updated: CanonicalFilterRule[] = [];
  for (const item of rawRules) {
    const parsed = canonicalFilterRuleSchema.safeParse(item);
    if (!parsed.success) continue;
    const rule = parsed.data;
    if (rule.dimId !== "tag") {
      updated.push(rule);
      continue;
    }
    const res = rewriteTagArray(rule.values, sourceTag, targetTag);
    if (res.changed) changed = true;
    if (res.nextTags.length > 0) updated.push({ dimId: rule.dimId, operator: rule.operator, values: res.nextTags });
    else changed = true;
  }
  return { changed, rules: normalizeFilterRules(updated) };
}

function rewriteFilterNode(record: Record<string, unknown>, sourceTag: string, targetTag: string | null): boolean {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey) return false;
  let changed = false;
  if (typeof record.tag === "string" && normalizeTagKey(record.tag) === sourceKey) {
    if (targetTag !== null) {
      if (record.tag !== targetTag) {
        record.tag = targetTag;
        changed = true;
      }
    } else {
      delete record.tag;
      changed = true;
    }
  }
  if (Array.isArray(record.rules)) {
    const res = rewriteRulesArray(record.rules, sourceTag, targetTag);
    if (res.changed) {
      changed = true;
      if (res.rules && res.rules.length > 0) record.rules = res.rules;
      else delete record.rules;
    }
  }
  return changed;
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    // intentional-fallback: skip corrupt JSON config row during workspace tag rewrite.
    return null;
  }
}

function rewriteSavedViewFilterJson(
  filterJson: string,
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly nextJson: string } {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey || !filterJson.toLowerCase().includes(sourceKey)) return { changed: false, nextJson: filterJson };
  const obj = parseJsonObjectSafe(filterJson);
  if (!obj) return { changed: false, nextJson: filterJson };
  let changed = rewriteFilterNode(obj, sourceTag, targetTag);
  if (obj.taskFilter && typeof obj.taskFilter === "object" && !Array.isArray(obj.taskFilter)) {
    if (rewriteFilterNode(obj.taskFilter as Record<string, unknown>, sourceTag, targetTag)) changed = true;
  }
  return changed ? { changed: true, nextJson: JSON.stringify(obj) } : { changed: false, nextJson: filterJson };
}

function rewriteJsonObjectTagArrayField(
  rawJson: string,
  fieldKey: string,
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly nextJson: string } {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey || !rawJson.toLowerCase().includes(sourceKey)) return { changed: false, nextJson: rawJson };
  const obj = parseJsonObjectSafe(rawJson);
  if (!obj || !Array.isArray(obj[fieldKey])) return { changed: false, nextJson: rawJson };
  const res = rewriteTagArray(obj[fieldKey], sourceTag, targetTag);
  if (!res.changed) return { changed: false, nextJson: rawJson };
  obj[fieldKey] = res.nextTags;
  return { changed: true, nextJson: JSON.stringify(obj) };
}

function rewriteJsonTagArrayString(
  rawJson: string,
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly nextJson: string } {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey || !rawJson.toLowerCase().includes(sourceKey)) return { changed: false, nextJson: rawJson };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    // intentional-fallback: skip corrupt JSON tag array during tag rewrite.
    return { changed: false, nextJson: rawJson };
  }
  if (!Array.isArray(parsed)) return { changed: false, nextJson: rawJson };
  const res = rewriteTagArray(parsed, sourceTag, targetTag);
  return res.changed ? { changed: true, nextJson: JSON.stringify(res.nextTags) } : { changed: false, nextJson: rawJson };
}

export function rewriteWorkspaceTagConfigSitesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): SavedViewId[] {
  for (const tok of ctx.db.select().from(apiTokens).where(eq(apiTokens.workspaceId, workspaceId)).all()) {
    const res = rewriteJsonObjectTagArrayField(tok.scopeJson, "tagAllowlist", sourceTag, targetTag);
    if (res.changed) ctx.db.update(apiTokens).set({ scopeJson: res.nextJson, updatedAt: ts }).where(eq(apiTokens.id, tok.id)).run();
  }

  for (const job of ctx.db.select().from(agentBriefingJobs).where(eq(agentBriefingJobs.workspaceId, workspaceId)).all()) {
    const res = rewriteJsonObjectTagArrayField(job.targetJson, "tags", sourceTag, targetTag);
    if (res.changed) ctx.db.update(agentBriefingJobs).set({ targetJson: res.nextJson, updatedAt: ts }).where(eq(agentBriefingJobs.id, job.id)).run();
  }

  for (const hook of ctx.db.select().from(ingestWebhooks).where(eq(ingestWebhooks.workspaceId, workspaceId)).all()) {
    const res = rewriteJsonTagArrayString(hook.tagsJson, sourceTag, targetTag);
    if (res.changed) ctx.db.update(ingestWebhooks).set({ tagsJson: res.nextJson }).where(eq(ingestWebhooks.id, hook.id)).run();
  }

  for (const pack of ctx.db.select().from(contextPacks).where(eq(contextPacks.workspaceId, workspaceId)).all()) {
    const res = rewriteJsonObjectTagArrayField(pack.rulesJson, "tags", sourceTag, targetTag);
    if (res.changed) {
      ctx.db.update(contextPacks).set({ rulesJson: res.nextJson, updatedAt: ts }).where(eq(contextPacks.id, pack.id)).run();
      syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.ContextPack, entityId: pack.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.ContextPack, scopeRootId: pack.id, occurredAt: ts });
    }
  }

  const updatedViewIds: SavedViewId[] = [];
  for (const view of ctx.db.select().from(savedViews).where(eq(savedViews.workspaceId, workspaceId)).all()) {
    const res = rewriteSavedViewFilterJson(view.filterJson, sourceTag, targetTag);
    if (!res.changed) continue;
    ctx.db.update(savedViews).set({ filterJson: res.nextJson, updatedAt: ts }).where(eq(savedViews.id, view.id)).run();
    syncEntries.push({
      entityType: CORE_ENTITY_TYPES.byKey.SavedView,
      entityId: view.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.SavedView,
      scopeRootId: view.id,
      spaceId: null as SpaceId | null,
      entitySubtype: view.targetEntityType,
      occurredAt: ts,
    });
    updatedViewIds.push(asSavedViewId(view.id));
  }
  return updatedViewIds;
}
