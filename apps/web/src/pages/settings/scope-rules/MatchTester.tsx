import type { MatchedProjectScopeRule } from "@inkade/ade-kit";
import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Input, SettingRow } from "@inkade/ui";
import { SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatMatchTypeLabel } from "./rule-form-schema.ts";
import { SpaceBadgesPair } from "./SpaceBadgesPair.tsx";

export interface MatchTesterProps {
  readonly testInput: string;
  readonly onTestInputChange: (next: string) => void;
  readonly matchedRules: readonly MatchedProjectScopeRule[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
}

export function MatchTester({
  testInput,
  onTestInputChange,
  matchedRules,
  spaceById,
}: MatchTesterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const topMatch = matchedRules[0]?.rule ?? null;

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
        <Input
          aria-label={t("settings.liveMatcherTitle")}
          onChange={(e) => onTestInputChange(e.target.value)}
          placeholder={t("settings.liveMatcherPlaceholder")}
          size="sm"
          value={testInput}
        />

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
