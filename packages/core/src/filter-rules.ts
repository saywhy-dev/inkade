import { z } from "zod";
import { FILTER_RULE_OPERATORS, type FilterRuleOperator } from "./domain-constants-pure.ts";
import {
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  mergeLegacyScalarParams,
  normalizeFilterRules,
  type CanonicalFilterRule,
  type FilterRuleDraft,
  type LegacyScalarFilterParams,
  type ScalarFilterParams,
} from "./filter-rules-pure.ts";

export {
  FILTER_RULE_OPERATORS,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  mergeLegacyScalarParams,
  normalizeFilterRules,
  type CanonicalFilterRule,
  type FilterRuleDraft,
  type FilterRuleOperator,
  type LegacyScalarFilterParams,
  type ScalarFilterParams,
};

export const canonicalFilterRuleOperatorSchema = z.enum(FILTER_RULE_OPERATORS.values);

export const canonicalFilterRuleSchema = z.object({
  dimId: z.string().min(1).max(64),
  operator: canonicalFilterRuleOperatorSchema,
  values: z.array(z.string().min(1).max(200)).min(1).max(50),
});
