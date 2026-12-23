import {
  QUERY_FILTER_OPERATORS,
  type QueryFilterOperator,
} from "../domain-constants-pure.ts";
import { defineLiteralSet } from "../domain-literals.ts";
export const MAX_IN_OPERATOR_PARAMS = 500;

export const CUSTOM_TYPE_RANGE_LOWER = "custom:";
export const CUSTOM_TYPE_RANGE_UPPER = "custom;";

export { QUERY_FILTER_OPERATORS, type QueryFilterOperator };

export const ALL_QUERY_MATRIX_OPERATORS = /*#__PURE__*/ defineLiteralSet([
  ...QUERY_FILTER_OPERATORS.values,
  "custom_prefix",
  "fts",
]);

export type QueryMatrixOperator = (typeof ALL_QUERY_MATRIX_OPERATORS.values)[number];

export type OperatorComplexityClass = "index" | "bounded_scan";

export interface OperatorIndexSpec {
  readonly operator: QueryMatrixOperator;
  readonly complexityClass: OperatorComplexityClass;
  readonly asymptoticCost: "O(log N)" | "O(K) bounded";
  readonly sqlTemplate: string;
  readonly supportsScalar: boolean;
  readonly supportsProperty: boolean;
  readonly supportsOrGroup: boolean;
  readonly requiresLeadingScope: boolean;
  readonly maxBindParams?: number;
  readonly description: string;
}

export const OPERATOR_INDEX_MATRIX: Readonly<Record<QueryMatrixOperator, OperatorIndexSpec>> = {
  eq: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Eq,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col = ?",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: true,
    requiresLeadingScope: false,
    description: "Exact equality using leading/covering B-Tree index lookup.",
  },
  neq: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Neq,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col != ? (NULL-safe branch when checking nullable columns)",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: false,
    requiresLeadingScope: true,
    description: "Inequality over indexed prefix narrowed by workspace/type/space scope.",
  },
  gt: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Gt,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col > ?",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: false,
    requiresLeadingScope: false,
    description: "Lower-bounded range seek on B-Tree index.",
  },
  gte: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Gte,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col >= ?",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: false,
    requiresLeadingScope: false,
    description: "Inclusive lower-bounded range seek on B-Tree index.",
  },
  lt: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Lt,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col < ?",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: false,
    requiresLeadingScope: false,
    description: "Upper-bounded range seek on B-Tree index.",
  },
  lte: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Lte,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col <= ?",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: false,
    requiresLeadingScope: false,
    description: "Inclusive upper-bounded range seek on B-Tree index.",
  },
  in: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.In,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "col IN (?, ... <= 500)",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: false,
    requiresLeadingScope: false,
    maxBindParams: MAX_IN_OPERATOR_PARAMS,
    description: "Bounded multi-value index probe capped at 500 bound parameters.",
  },
  custom_prefix: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.CustomPrefix,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "type_id >= 'custom:' AND type_id < 'custom;'",
    supportsScalar: true,
    supportsProperty: false,
    supportsOrGroup: false,
    requiresLeadingScope: false,
    description: "ASCII-ordered closed-open B-Tree range replacing LIKE 'custom:%'.",
  },
  fts: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Fts,
    complexityClass: "index",
    asymptoticCost: "O(log N)",
    sqlTemplate: "fts_table MATCH ?",
    supportsScalar: false,
    supportsProperty: false,
    supportsOrGroup: false,
    requiresLeadingScope: true,
    description: "Full-text inverted index probe via FTS5 MATCH.",
  },
  contains: {
    operator: ALL_QUERY_MATRIX_OPERATORS.byKey.Contains,
    complexityClass: "bounded_scan",
    asymptoticCost: "O(K) bounded",
    sqlTemplate: "LOWER(col) LIKE ? ESCAPE '\\'",
    supportsScalar: true,
    supportsProperty: true,
    supportsOrGroup: true,
    requiresLeadingScope: true,
    description:
      "Case-insensitive substring match bounded by mandatory leading workspace_id/type_id/space_id scope constraints.",
  },
};

export function getOperatorIndexSpec(op: QueryMatrixOperator): OperatorIndexSpec {
  return OPERATOR_INDEX_MATRIX[op];
}

export function isIndexedOperator(op: QueryMatrixOperator): boolean {
  return OPERATOR_INDEX_MATRIX[op].complexityClass === "index";
}
