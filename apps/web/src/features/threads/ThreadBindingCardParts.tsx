import {
  isSafeExternalDeepLink,
  type AdeThreadBinding,
  type AgentActivityItem,
  type AgentSteeringMode,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ApprovalActivitySection } from "../agents/ApprovalActivitySection.tsx";
import {
  Badge,
  Button,
  cn,
  CopyButton,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ThinkingIndicator,
} from "@inkade/ui";
import {
  CheckSquareIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderKanbanIcon,
  GitDiffIcon,
  LockIcon,
  MoreHorizontalIcon,
  SendAltIcon,
  ShieldCheckIcon,
  ShieldWarningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { BINDING_ACTION_DESCRIPTORS, type BindingActionDescriptor } from "./thread-binding-actions.ts";
import {
  getBindingHeadingSlug,
  getBindingQuote,
  type ThreadScopePosture,
  type ThreadTokenScopeShield,
} from "./thread-projections.ts";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

const SCOPE_SHIELD_CONFIG: Readonly<
  Record<
    ThreadScopePosture,
    {
      readonly variant: "secondary" | "warning" | "outline";
      readonly labelKey:
        | "mobile.threads.scopeReadOnly"
        | "mobile.threads.scopeApprovalGated"
        | "mobile.threads.scopeWritable";
      readonly Icon: typeof LockIcon;
      readonly iconClassName: string;
    }
  >
> = {
  read_only: { variant: "secondary", labelKey: "mobile.threads.scopeReadOnly", Icon: LockIcon, iconClassName: "size-3" },
  approval_gated: { variant: "warning", labelKey: "mobile.threads.scopeApprovalGated", Icon: ShieldWarningIcon, iconClassName: "size-3 text-warning-text" },
  writable: { variant: "outline", labelKey: "mobile.threads.scopeWritable", Icon: ShieldCheckIcon, iconClassName: "size-3 text-success-text" },
};

export function ThreadBindingCardHeader({
  binding,
  isDetail,
  isCompletedCalm,
  isReadOnly,
  scopeShield,
  isRenaming,
  draftTitle,
  renamePending,
  onDraftTitleChange,
  onConfirmRename,
  onCancelRename,
  onMarkRead,
  onUnbind,
  onInvokeAction,
}: {
  readonly binding: AdeThreadBinding;
  readonly isDetail: boolean;
  readonly isCompletedCalm: boolean;
  readonly isReadOnly: boolean;
  readonly scopeShield: ThreadTokenScopeShield | null;
  readonly isRenaming: boolean;
  readonly draftTitle: string;
  readonly renamePending: boolean;
  readonly onDraftTitleChange: (title: string) => void;
  readonly onConfirmRename: () => void;
  readonly onCancelRename: () => void;
  readonly onMarkRead: (item: AdeThreadBinding) => void;
  readonly onUnbind: (item: AdeThreadBinding) => void;
  readonly onInvokeAction: (action: BindingActionDescriptor) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const shieldConfig = scopeShield ? SCOPE_SHIELD_CONFIG[scopeShield.posture] : null;
  const quote = getBindingQuote(binding);
  return (
    <div className={isDetail ? "flex flex-col gap-3 pb-4" : "flex flex-col gap-2.5"}>
      <div className="flex min-h-[2rem] items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <AdeThreadChip
            binding={binding}
            onMarkRead={isReadOnly ? undefined : onMarkRead}
            onOpenInAde={(item) => openBindingInHostOrTab(item)}
            onUnbind={isReadOnly ? undefined : onUnbind}
          />
          {scopeShield && shieldConfig ? (
            <Badge
              className="gap-1"
              data-scope-mode={scopeShield.posture}
              data-testid="thread-scope-shield"
              size="sm"
              title={scopeShield.denyHardDelete ? t("agentControl.scopeNoHardDelete") : undefined}
              variant={shieldConfig.variant}
            >
              <shieldConfig.Icon aria-hidden="true" className={shieldConfig.iconClassName} />
              <span>
                {t(shieldConfig.labelKey)}
                {" · "}
                {scopeShield.allSpaces
                  ? t("agentControl.scopeAllSpaces")
                  : t("agentControl.scopeSpacesCount", { count: scopeShield.spaceCount ?? 0 })}
              </span>
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <CopyButton
            copiedLabel={t("inspector.copiedThreadId")}
            label={t("inspector.copyThreadId")}
            value={binding.externalThreadId}
          />
          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={t("common.moreActions")}
                  disabled={isReadOnly}
                  size="icon-xs"
                  variant="ghost"
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {BINDING_ACTION_DESCRIPTORS.filter((action) => action.whenInMenu(binding)).map((action) => {
                const ActionIcon = action.Icon;
                return (
                  <MenuItem
                    key={action.id}
                    onClick={() => onInvokeAction(action)}
                    variant={action.menuVariant}
                  >
                    <ActionIcon />
                    {t(action.labelKey)}
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {isRenaming ? (
        <div className="flex items-center gap-1.5" data-testid="thread-rename-form">
          <Input
            aria-label={t("threads.renamePlaceholder")}
            className="flex-1 text-sm"
            disabled={renamePending}
            onChange={(e) => onDraftTitleChange(e.target.value)}
            onKeyDown={(e) => {
              if (isImeReactKeyEvent(e)) return;
              if (e.key === "Enter" && draftTitle.trim()) {
                e.preventDefault();
                onConfirmRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancelRename();
              }
            }}
            placeholder={t("threads.renamePlaceholder")}
            size="sm"
            value={draftTitle}
          />
          <Button
            disabled={!draftTitle.trim()}
            loading={renamePending}
            onClick={onConfirmRename}
            size="xs"
            type="button"
          >
            {t("common.save")}
          </Button>
          <Button
            disabled={renamePending}
            onClick={onCancelRename}
            size="xs"
            type="button"
            variant="ghost"
          >
            {t("common.cancel")}
          </Button>
        </div>
      ) : (
        <h3
          className={cn(
            isDetail ? "text-base tracking-tight" : "text-sm",
            isCompletedCalm ? "font-medium text-foreground/70" : "font-semibold text-foreground",
          )}
          data-thread-title-tone={isCompletedCalm ? "calm" : "active"}
        >
          {binding.title}
        </h3>
      )}

      {quote && (
        <blockquote
          className={
            isDetail
              ? "border-l-2 border-border pl-3 text-xs leading-relaxed text-muted-foreground"
              : "line-clamp-2 rounded-md bg-muted/35 px-2.5 py-1.5 text-xs text-muted-foreground"
          }
        >
          {quote}
        </blockquote>
      )}
    </div>
  );
}

export function ThreadBindingSteeringPanel({
  binding,
  steeringDraft,
  steeringMode,
  disabled = false,
  isPending,
  onToggleMode,
  onDraftChange,
  onSend,
}: {
  readonly binding: AdeThreadBinding;
  readonly steeringDraft: string;
  readonly steeringMode: AgentSteeringMode;
  readonly disabled?: boolean | undefined;
  readonly isPending: boolean;
  readonly onToggleMode: () => void;
  readonly onDraftChange: (value: string) => void;
  readonly onSend: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
      <div className="flex items-center justify-between gap-2">
        <ThinkingIndicator showTimer size="sm" startedAt={binding.runningSince ?? binding.lastSyncedAt} />
        <Button disabled={disabled} onClick={onToggleMode} size="xs" type="button" variant="outline">
          {steeringMode === "interrupt"
            ? t("agentControl.steeringInterruptMode")
            : t("agentControl.steeringQueueMode")}
        </Button>
      </div>
      <div className="flex items-center gap-1.5">
        <Input
          className="flex-1 text-xs"
          disabled={disabled}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (isImeReactKeyEvent(e) || disabled) return;
            if (e.key === "Enter" && !e.shiftKey && steeringDraft.trim()) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder={t("agentControl.steeringPlaceholder")}
          size="sm"
          value={steeringDraft}
        />
        <Button disabled={disabled || !steeringDraft.trim() || isPending} onClick={onSend} size="sm" type="button">
          <SendAltIcon className="size-3.5" />
          <span>{t("agentControl.steeringSend")}</span>
        </Button>
      </div>
      {binding.steeringQueue && binding.steeringQueue.length > 0 && (
        <div className="flex flex-col gap-1 pt-0.5">
          {binding.steeringQueue.slice(-2).map((note) => (
            <div
              className="flex items-center justify-between gap-2 rounded bg-muted/45 px-2 py-1 text-[11px]"
              key={note.id}
            >
              <span className="truncate text-foreground/85">{note.text}</span>
              <Badge size="sm" variant={note.deliveredAt ? "success" : "secondary"}>
                {note.deliveredAt
                  ? t("agentControl.steeringDeliveredBadge")
                  : note.mode === "interrupt"
                    ? t("agentControl.steeringInterruptBadge")
                    : t("agentControl.steeringQueuedBadge")}
              </Badge>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ThreadBindingActivitiesBlock({
  activities,
}: {
  readonly activities: readonly AgentActivityItem[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-muted/30 px-3 py-2.5" data-slot="thread-activities">
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {t("threads.activitiesHeading")}
      </span>
      <ApprovalActivitySection activities={activities} />
    </div>
  );
}

export function ThreadBindingSummaryBlock({
  binding,
  isDetail,
  onOpenTarget,
}: {
  readonly binding: AdeThreadBinding;
  readonly isDetail: boolean;
  readonly onOpenTarget: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!binding.lastSummary) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {isDetail && binding.status === "completed" && binding.target.entityType === "document" && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {t("threads.auditDiffHeading")}
          </span>
          <Button onClick={onOpenTarget} size="xs" variant="ghost">
            <GitDiffIcon className="size-3.5" />
            <span>{t("threads.viewDocDiff")}</span>
          </Button>
        </div>
      )}
      <p
        className={
          isDetail
            ? "text-xs leading-relaxed text-foreground/85"
            : "line-clamp-3 text-xs leading-relaxed text-foreground/85"
        }
      >
        {binding.lastSummary}
      </p>
    </div>
  );
}

function renderTargetIcon(entityType: AdeThreadBinding["target"]["entityType"]): React.ReactElement {
  if (entityType === "task") return <CheckSquareIcon className="size-3.5 shrink-0" />;
  if (entityType === "project") return <FolderKanbanIcon className="size-3.5 shrink-0" />;
  return <FileTextIcon className="size-3.5 shrink-0" />;
}

export function ThreadBindingCardFooter({
  binding,
  sourceTargetTitle,
  isDetail,
  isReadOnly,
  hasPendingApproval,
  onOpenTarget,
  onInvokeAction,
}: {
  readonly binding: AdeThreadBinding;
  readonly sourceTargetTitle?: string | undefined;
  readonly isDetail: boolean;
  readonly isReadOnly: boolean;
  readonly hasPendingApproval: boolean;
  readonly onOpenTarget: () => void;
  readonly onInvokeAction: (action: BindingActionDescriptor) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const headingSlug = getBindingHeadingSlug(binding);
  return (
    <div
      className={
        isDetail
          ? "flex flex-wrap items-center justify-between gap-2 pt-3.5 text-xs"
          : "flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs"
      }
    >
      <button
        className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-muted-foreground hover:text-foreground hover:underline"
        onClick={onOpenTarget}
        type="button"
      >
        {renderTargetIcon(binding.target.entityType)}
        <span className="max-w-44 truncate">
          {binding.targetTitle ?? sourceTargetTitle ?? binding.target.entityId}
        </span>
        {headingSlug ? (
          <span className="max-w-36 truncate font-mono text-[11px] text-muted-foreground">
            #{headingSlug}
          </span>
        ) : null}
      </button>

      <div className="flex items-center gap-1.5">
        {BINDING_ACTION_DESCRIPTORS.filter((action) =>
          action.whenInFooter?.(binding, hasPendingApproval),
        ).map((action) => {
          const ActionIcon = action.Icon;
          return (
            <Button
              className="active:scale-[0.985] transition-[transform,colors] duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]"
              disabled={isReadOnly}
              key={action.id}
              onClick={() => onInvokeAction(action)}
              size="xs"
              variant={action.footerVariant ?? "ghost"}
            >
              <ActionIcon />
              {t(action.labelKey)}
            </Button>
          );
        })}
        {binding.deepLink && isSafeExternalDeepLink(binding.deepLink) ? (
          <Button
            className="active:scale-[0.985] transition-[transform,colors] duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]"
            render={<a href={binding.deepLink} rel="noreferrer noopener" target="_blank" />}
            size="xs"
            variant="outline"
          >
            <ExternalLinkIcon />
            {t("threads.openAde")}
          </Button>
        ) : isDetail ? null : (
          <span className="font-mono text-[11px] text-muted-foreground">
            {binding.externalThreadId}
          </span>
        )}
      </div>
    </div>
  );
}
