import {
  canonicalFilterRuleSchema,
  mapMarkdownOutsideCode,
  normalizeFilterRules,
  type CanonicalFilterRule,
} from "@inkade/core";

const INLINE_TAG_RE =
  /(^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/g;

/**
 * Rewrites or removes inline `#tag` tokens outside fenced and inline code blocks.
 * Only exact matches of `sourceTag` are modified; URL fragments and CSS hex colors
 * without leading delimiter are preserved.
 */
export function rewriteInlineTagInMarkdown(
  markdown: string,
  sourceTag: string,
  targetTag: string | null,
): string {
  if (!markdown || !markdown.includes("#") || !markdown.includes(sourceTag)) {
    return markdown;
  }

  let changed = false;
  const rewritten = mapMarkdownOutsideCode(markdown, (chunk) => {
    if (!chunk.includes(`#${sourceTag}`)) return chunk;
    INLINE_TAG_RE.lastIndex = 0;
    return chunk.replace(INLINE_TAG_RE, (whole, prefix: string, tagName: string) => {
      if (tagName !== sourceTag) {
        return whole;
      }
      changed = true;
      if (targetTag !== null) {
        return `${prefix}#${targetTag}`;
      }
      if (prefix === " " || prefix === "\t") {
        return "";
      }
      return prefix;
    });
  });

  if (!changed) return markdown;
  if (targetTag === null) {
    return rewritten.replace(/^ +(?=[^\s])/gm, (spaces, offset) =>
      offset === 0 || rewritten[offset - 1] === "\n" ? spaces : " ",
    ).replace(/^[ \t]+$/gm, "");
  }
  return rewritten;
}

function rewriteRulesArray(
  rawRules: unknown,
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly rules: CanonicalFilterRule[] | undefined } {
  if (!Array.isArray(rawRules)) {
    return { changed: false, rules: undefined };
  }
  let changed = false;
  const updated: CanonicalFilterRule[] = [];
  for (const item of rawRules) {
    const parsed = canonicalFilterRuleSchema.safeParse(item);
    if (!parsed.success) {
      continue;
    }
    const rule = parsed.data;
    if (rule.dimId !== "tag") {
      updated.push(rule);
      continue;
    }
    const nextValues: string[] = [];
    for (const val of rule.values) {
      if (val === sourceTag) {
        changed = true;
        if (targetTag !== null) {
          nextValues.push(targetTag);
        }
      } else {
        nextValues.push(val);
      }
    }
    if (nextValues.length > 0) {
      updated.push({ dimId: rule.dimId, operator: rule.operator, values: nextValues });
    } else {
      changed = true;
    }
  }
  return { changed, rules: normalizeFilterRules(updated) };
}

function rewriteFilterNode(
  record: Record<string, unknown>,
  sourceTag: string,
  targetTag: string | null,
): boolean {
  let changed = false;
  if (record.tag === sourceTag) {
    changed = true;
    if (targetTag !== null) {
      record.tag = targetTag;
    } else {
      delete record.tag;
    }
  }
  if (Array.isArray(record.rules)) {
    const res = rewriteRulesArray(record.rules, sourceTag, targetTag);
    if (res.changed) {
      changed = true;
      if (res.rules && res.rules.length > 0) {
        record.rules = res.rules;
      } else {
        delete record.rules;
      }
    }
  }
  return changed;
}

/** Updates legacy `tag` and canonical `rules` inside `saved_views.filter_json`. */
export function rewriteSavedViewFilterJson(
  filterJson: string,
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly nextJson: string } {
  if (!filterJson.includes(sourceTag)) {
    return { changed: false, nextJson: filterJson };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(filterJson);
  } catch (error) {
    if (error instanceof Error) {
      return { changed: false, nextJson: filterJson };
    }
    return { changed: false, nextJson: filterJson };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { changed: false, nextJson: filterJson };
  }
  const obj = parsed as Record<string, unknown>;
  let changed = rewriteFilterNode(obj, sourceTag, targetTag);
  if (obj.taskFilter && typeof obj.taskFilter === "object" && !Array.isArray(obj.taskFilter)) {
    if (rewriteFilterNode(obj.taskFilter as Record<string, unknown>, sourceTag, targetTag)) {
      changed = true;
    }
  }
  return changed ? { changed: true, nextJson: JSON.stringify(obj) } : { changed: false, nextJson: filterJson };
}
