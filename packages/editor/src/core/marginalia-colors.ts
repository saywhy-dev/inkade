import {
  COMMENT_COLOR_SPEC_MAP as CORE_COMMENT_COLOR_SPEC_MAP,
  COMMENT_COLOR_SPECS as CORE_COMMENT_COLOR_SPECS,
  getCommentColorSpec as coreGetCommentColorSpec,
  normalizeCommentColor as coreNormalizeCommentColor,
  type CommentColorSpec as CoreCommentColorSpec,
} from "@inkade/core/pure";

export type CommentColorSpec = CoreCommentColorSpec;
export const COMMENT_COLOR_SPECS = CORE_COMMENT_COLOR_SPECS;
export const COMMENT_COLOR_SPEC_MAP = CORE_COMMENT_COLOR_SPEC_MAP;
export const normalizeCommentColor = coreNormalizeCommentColor;
export const getCommentColorSpec = coreGetCommentColorSpec;
