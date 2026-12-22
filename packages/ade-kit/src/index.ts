import type { AdeKind } from "@inkade/core";

export interface AdeAdapterCapabilities {
  readonly adeKind: AdeKind;
  readonly supportsPinnedSidebar: boolean;
  readonly supportsInlinePreviewCard: boolean;
  readonly supportsProgrammaticSpawn: boolean;
  readonly supportsManagedSecrets: boolean;
}

export {
  CANCEL_ACK_TIMEOUTS_BY_LEVEL,
  evaluateProjectScopeRule,
  intersectScopeRuleWithTokenScope,
  matchProjectScopeRule,
  matchProjectScopeRules,
  normalizeGitRemote,
  pickLeastTrustedWakeSender,
  resolveCancelAckTimeoutMs,
  resolveMentionTarget,
  shouldSkipWakeLoop,
  type EffectiveScopeRuleIntersection,
  type MatchedProjectScopeRule,
  type ProjectScopeRuleCandidate,
  type RepoContext,
} from "@inkade/core";
export * from "./thread-sync-patch.ts";
export * from "./thread-sync.ts";
export * from "./steering.ts";
export * from "./prompts.ts";
export * from "./dispatch.ts";
