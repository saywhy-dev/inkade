import {
  intersectScopeRuleWithTokenScope,
  type MatchedProjectScopeRule,
} from "@inkade/ade-kit";
import type { ApiTokenRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  InlineCallout,
  Input,
  OptionalSelect,
  SettingRow,
} from "@inkade/ui";
import { InfoCircleIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { formatMatchTypeLabel } from "./rule-form-schema.ts";
import { SpaceBadgesPair } from "./SpaceBadgesPair.tsx";

export interface MatchTesterProps {
  readonly testInput: string;
  readonly onTestInputChange: (next: string) => void;
  readonly matchedRules: readonly MatchedProjectScopeRule[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly tokens?: readonly ApiTokenRecord[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
}

function SpaceIdListLabel({
  ids,
  spaceById,
  noneLabel,
  variant = "outline",
}: {
  readonly ids: readonly SpaceId[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly noneLabel: string;
  readonly variant?: "outline" | "secondary" | "warning" | "error" | "success" | undefined;
}): React.ReactElement {
  if (ids.length === 0) {
    return <span className="text-muted-foreground">{noneLabel}</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {ids.map((id) => (
        <Badge key={id} size="sm" variant={variant}>
          {spaceById.get(id)?.name ?? id}
        </Badge>
      ))}
    </div>
  );
}

export function MatchTester({
  testInput,
  onTestInputChange,
  matchedRules,
  spaceById,
  tokens = [],
  spaces,
}: MatchTesterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const topMatchEntry = matchedRules[0] ?? null;
  const topMatch = topMatchEntry?.rule ?? null;
  const allSpaces = useMemo(
    () => spaces ?? [...spaceById.values()],
    [spaceById, spaces],
  );
  const activeTokens = useMemo(
    () => tokens.filter((tok) => tok.revokedAt === null),
    [tokens],
  );
  const tokenOptions = useMemo(
    () => activeTokens.map((tok) => ({ value: tok.id, label: tok.name })),
    [activeTokens],
  );
  const selectedToken = useMemo(
    () =>
      selectedTokenId === null
        ? null
        : activeTokens.find((tok) => tok.id === selectedTokenId) ?? null,
    [activeTokens, selectedTokenId],
  );
  const effectiveIntersection = useMemo(
    () =>
      topMatchEntry && selectedToken
        ? intersectScopeRuleWithTokenScope(topMatchEntry, selectedToken.scope, allSpaces)
        : null,
    [allSpaces, selectedToken, topMatchEntry],
  );

  return (
    <SettingRow
      badge={
        testInput.trim() ? (
          <Badge size="sm" variant={matchedRules.length > 0 ? "success" : "secondary"}>
            {t("settings.matchedRulesCount", { count: matchedRules.length })}
          </Badge>
        ) : null
      }
      description={t("settings.liveMatcherDesc")}
      layout="vertical"
      title={
        <span className="inline-flex items-center gap-1.5">
          <SparklesIcon className="size-4 text-primary" />
          <span>{t("settings.liveMatcherTitle")}</span>
        </span>
      }
    >
      <div className="flex flex-col gap-2.5">
        <InlineCallout icon={<InfoCircleIcon />} tone="info">
          {t("settings.rulesNarrowingBoundaryNotice")}
        </InlineCallout>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Input
            aria-label={t("settings.liveMatcherTitle")}
            className="sm:col-span-2"
            onChange={(e) => onTestInputChange(e.target.value)}
            placeholder={t("settings.liveMatcherPlaceholder")}
            size="sm"
            value={testInput}
          />
          {activeTokens.length > 0 ? (
            <OptionalSelect
              ariaLabel={t("settings.matchTesterTokenLabel")}
              emptyLabel={t("settings.matchTesterAllTokensOption")}
              onValueChange={setSelectedTokenId}
              options={tokenOptions}
              size="sm"
              value={selectedTokenId}
            />
          ) : null}
        </div>

        {!testInput.trim() ? (
          <p className="text-xs text-muted-foreground">{t("settings.liveMatcherIdleHint")}</p>
        ) : !topMatch ? (
          <div className="rounded-md bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
            {t("settings.liveMatcherNoMatch")}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5 rounded-md bg-success/[0.07] p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{t("settings.topMatchLabel")}</span>
              <Badge size="sm" variant="outline">
                {formatMatchTypeLabel(topMatch.matchType, t)}
              </Badge>
              <code className="font-mono font-semibold text-foreground">{topMatch.pattern}</code>
              <Badge size="sm" variant="secondary">
                {t("settings.priorityBadge", { priority: topMatch.priority })}
              </Badge>
            </div>

            <SpaceBadgesPair
              className="flex flex-wrap items-center gap-1.5 [&_>span:nth-child(3)]:ms-2 [&_.text-muted-foreground]:text-muted-foreground"
              readonlySpaceIds={topMatch.readonlySpaceIds}
              showIcons
              spaceById={spaceById}
              writableSpaceIds={topMatch.writableSpaceIds}
            />

            {topMatch.defaultInboxSpaceId || topMatch.defaultResearchSpaceId ? (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground">
                  {t("settings.matchTesterDefaultDropLabel")}
                </span>
                {topMatch.defaultInboxSpaceId ? (
                  <Badge size="sm" variant="outline">
                    {t("settings.matchTesterDefaultInboxLabel")}:{" "}
                    {spaceById.get(topMatch.defaultInboxSpaceId)?.name ??
                      topMatch.defaultInboxSpaceId}
                  </Badge>
                ) : null}
                {topMatch.defaultResearchSpaceId ? (
                  <Badge size="sm" variant="outline">
                    {t("settings.matchTesterDefaultResearchLabel")}:{" "}
                    {spaceById.get(topMatch.defaultResearchSpaceId)?.name ??
                      topMatch.defaultResearchSpaceId}
                  </Badge>
                ) : null}
              </div>
            ) : null}

            {effectiveIntersection ? (
              <div
                className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-background/80 p-2.5"
                data-testid="match-tester-effective-scope"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {t("settings.matchTesterEffectiveTitle")}
                  </span>
                  <Badge
                    size="sm"
                    variant={effectiveIntersection.narrowedByToken ? "warning" : "success"}
                  >
                    {effectiveIntersection.narrowedByToken
                      ? t("settings.matchTesterNarrowedBadge")
                      : t("settings.matchTesterNotNarrowedBadge")}
                  </Badge>
                </div>
                {effectiveIntersection.deniedByScopeConstraint ? (
                  <p
                    className="text-[11px] font-medium text-destructive-text"
                    data-testid="match-tester-constraint-denied"
                  >
                    {t("settings.matchTesterConstraintDeniedNotice")}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">
                    {t("settings.matchTesterEffectiveWritable")}:
                  </span>
                  <SpaceIdListLabel
                    ids={effectiveIntersection.effectiveWritableSpaceIds}
                    noneLabel={t("settings.matchTesterNoneLabel")}
                    spaceById={spaceById}
                    variant="success"
                  />
                </div>
                {effectiveIntersection.effectiveAppendSpaceIds.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">
                      {t("settings.matchTesterEffectiveAppend")}:
                    </span>
                    <SpaceIdListLabel
                      ids={effectiveIntersection.effectiveAppendSpaceIds}
                      noneLabel={t("settings.matchTesterNoneLabel")}
                      spaceById={spaceById}
                      variant="secondary"
                    />
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">
                    {t("settings.matchTesterEffectiveReadonly")}:
                  </span>
                  <SpaceIdListLabel
                    ids={effectiveIntersection.effectiveReadonlySpaceIds}
                    noneLabel={t("settings.matchTesterNoneLabel")}
                    spaceById={spaceById}
                    variant="outline"
                  />
                </div>
                {effectiveIntersection.deniedByTokenSpaceIds.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-destructive-text">
                      {t("settings.matchTesterEffectiveDenied")}:
                    </span>
                    <SpaceIdListLabel
                      ids={effectiveIntersection.deniedByTokenSpaceIds}
                      noneLabel={t("settings.matchTesterNoneLabel")}
                      spaceById={spaceById}
                      variant="error"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

            {topMatch.extraInstructions ? (
              <div className="border-t border-success-border pt-2 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground">
                  {t("settings.extraInstructionsPreview")}
                </span>{" "}
                {topMatch.extraInstructions}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </SettingRow>
  );
}
