import { AGENT_ACTIVITY_KINDS, type AgentActivityItem, type AgentActivityKind } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { formatLocalHmTimestamp } from "../shared/formatters.ts";

const ACTIVITY_KIND_LABEL_KEYS: Readonly<
  Record<
    AgentActivityKind,
    | "common.activityThought"
    | "common.activityAction"
    | "common.activityPlan"
    | "common.activityElicitation"
    | "common.activityResponse"
    | "common.activityError"
  >
> = {
  [AGENT_ACTIVITY_KINDS.byKey.Thought]: "common.activityThought",
  [AGENT_ACTIVITY_KINDS.byKey.Action]: "common.activityAction",
  [AGENT_ACTIVITY_KINDS.byKey.Plan]: "common.activityPlan",
  [AGENT_ACTIVITY_KINDS.byKey.Elicitation]: "common.activityElicitation",
  [AGENT_ACTIVITY_KINDS.byKey.Response]: "common.activityResponse",
  [AGENT_ACTIVITY_KINDS.byKey.Error]: "common.activityError",
};

export interface ApprovalActivitySectionProps {
  readonly activities: readonly AgentActivityItem[];
}

export function ApprovalActivitySection({
  activities,
}: ApprovalActivitySectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (activities.length === 0) return null;

  return (
    <ul className="flex flex-col gap-1" data-slot="approval-activities">
      {activities.slice(-8).map((activity) => (
        <li className="rounded-md bg-muted/30 px-2 py-1.5 text-[11px]" key={activity.id}>
          <details>
            <summary className="flex cursor-pointer items-start justify-between gap-2 text-left">
              <span className="min-w-0 flex-1 text-foreground/85">
                <span className="mr-1.5 rounded bg-muted px-1 py-0.5 text-[11px] font-medium text-muted-foreground">
                  {t(ACTIVITY_KIND_LABEL_KEYS[activity.kind])}
                </span>
                {activity.summary}
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {formatLocalHmTimestamp(activity.createdAt)}
              </span>
            </summary>
            {activity.detail?.trim() ? (
              <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-t border-border/60 pt-1 text-[11px] leading-relaxed text-muted-foreground">
                {activity.detail}
              </pre>
            ) : (
              <span className="sr-only">{t("agentControl.activityDetailEmpty")}</span>
            )}
          </details>
        </li>
      ))}
    </ul>
  );
}
