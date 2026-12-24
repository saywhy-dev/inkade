import type { AgendaColorMode, CalendarSubId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDeleteCalendarSubscriptionMutation,
  useInkadeCalendarSubscriptions,
  useRefreshCalendarSubscriptionMutation,
  useUpdateCalendarSubscriptionMutation,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  ConfirmActionDialog,
  EmptyState,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
} from "@inkade/ui";
import { CopyIcon, GlobeIcon, LockIcon, PlusIcon, RefreshIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { copyTextToClipboard } from "../../context-pack/clipboard.ts";
import { formatTimestamp } from "../../shell/dates.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { AGENDA_SUBSCRIPTION_COLORS } from "./agenda-event-colors.ts";
import { AddSubscriptionForm } from "./AgendaSubscriptionForm.tsx";

export function formatCalendarLastSynced(
  lastSyncedAt: string | null | undefined,
  translate: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (!lastSyncedAt) return translate("tasks.agendaCalendarNeverSynced");
  const parsed = Date.parse(lastSyncedAt);
  if (!Number.isFinite(parsed)) return translate("tasks.agendaCalendarNeverSynced");
  return translate("tasks.agendaCalendarLastSynced", {
    time: formatTimestamp(lastSyncedAt, { variant: "local-short" }),
  });
}

const COLOR_MODE_LABEL_KEYS = {
  space: "tasks.agendaColorBySpace",
  project: "tasks.agendaColorByProject",
  priority: "tasks.agendaColorByPriority",
} as const;

export interface AgendaColorModeControlProps {
  readonly colorMode: AgendaColorMode;
  readonly onColorModeChange: (mode: AgendaColorMode) => void;
}

function AgendaColorModeControl({
  colorMode,
  onColorModeChange,
}: AgendaColorModeControlProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="truncate text-[11px] font-medium text-muted-foreground">
        {t("tasks.agendaColorModeLabel")}
      </span>
      <SegmentedControl size="sm">
        {(Object.keys(COLOR_MODE_LABEL_KEYS) as AgendaColorMode[]).map((mode) => (
          <SegmentedControlItem
            data-agenda-color-mode={mode}
            key={mode}
            onClick={() => onColorModeChange(mode)}
            pressed={colorMode === mode}
          >
            {t(COLOR_MODE_LABEL_KEYS[mode])}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

function SubscriptionColorSwatches({
  current,
  disabled,
  onSelect,
}: {
  readonly current: string;
  readonly disabled: boolean;
  readonly onSelect: (color: string) => void;
}): React.ReactElement {
  return (
    <div className="grid grid-cols-4 gap-1.5" data-agenda-swatch-palette="">
      {AGENDA_SUBSCRIPTION_COLORS.map((color) => (
        <button
          aria-label={color}
          aria-pressed={current.toLowerCase() === color.toLowerCase()}
          className={cn(
            "size-4 rounded-full border transition-transform duration-[var(--duration-micro)]",
            current.toLowerCase() === color.toLowerCase()
              ? "scale-110 border-foreground/80 ring-1 ring-foreground/40"
              : "border-transparent hover:scale-110",
          )}
          data-agenda-swatch={color}
          disabled={disabled}
          key={color}
          onClick={() => onSelect(color)}
          style={{ backgroundColor: color }}
          type="button"
        />
      ))}
    </div>
  );
}

export interface AgendaCalendarLayersProps {
  readonly readonly: boolean;
  readonly colorMode: AgendaColorMode;
  readonly onColorModeChange: (mode: AgendaColorMode) => void;
}

/**
 * Calendar Layers: task color mode, external ICS subscription management (enable/disable, real
 * palette recolor persisted through `updateSubscription`, sync state, manual refresh) and the
 * outbound `feed.ics` link copy.
 */
export function AgendaCalendarLayers({
  readonly,
  colorMode,
  onColorModeChange,
}: AgendaCalendarLayersProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const subscriptionsQuery = useInkadeCalendarSubscriptions();
  const updateMutation = useUpdateCalendarSubscriptionMutation();
  const deleteMutation = useDeleteCalendarSubscriptionMutation();
  const refreshMutation = useRefreshCalendarSubscriptionMutation();
  const [refreshingId, setRefreshingId] = useState<CalendarSubId | null>(null);
  const [copyingFeed, setCopyingFeed] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDeleteSub, setPendingDeleteSub] = useState<{
    readonly id: CalendarSubId;
    readonly name: string;
  } | null>(null);

  const subscriptions = subscriptionsQuery.data ?? [];

  const handleToggleEnabled = (id: CalendarSubId, enabled: boolean): void => {
    void updateMutation
      .mutateAsync({ subscriptionId: id, input: { enabled } })
      .catch((error: unknown) => inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), error));
  };

  const handleRecolor = (id: CalendarSubId, color: string): void => {
    void updateMutation
      .mutateAsync({ subscriptionId: id, input: { color } })
      .catch((error: unknown) => inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), error));
  };

  const handleRefresh = async (id: CalendarSubId): Promise<void> => {
    setRefreshingId(id);
    try {
      const res = await refreshMutation.mutateAsync(id);
      if (res.subscription.lastError) {
        inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), res.subscription.lastError);
        return;
      }
      inkadeNotifier.success(t("tasks.agendaCalendarRefreshedToast", { count: res.syncedCount }));
    } catch (error) {
      inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), error);
    } finally {
      setRefreshingId(null);
    }
  };

  const handleDelete = async (id: CalendarSubId): Promise<void> => {
    try {
      await deleteMutation.mutateAsync(id);
      inkadeNotifier.success(t("tasks.agendaCalendarRemovedToast"));
    } catch (error) {
      inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), error);
      throw error;
    }
  };

  const handleCopyFeed = async (): Promise<void> => {
    if (copyingFeed) return;
    setCopyingFeed(true);
    try {
      const { feedUrl } = await client.calendar.createFeedToken();
      const copied = await copyTextToClipboard(feedUrl);
      if (copied) inkadeNotifier.success(t("tasks.agendaFeedCopiedToast"));
      else inkadeNotifier.error(t("tasks.agendaFeedCopyFailed"));
    } catch (error) {
      inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), error);
    } finally {
      setCopyingFeed(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 px-2 py-2" data-testid="agenda-calendar-layers">
      <AgendaColorModeControl colorMode={colorMode} onColorModeChange={onColorModeChange} />
      <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <GlobeIcon className="size-3" />
            {t("tasks.agendaCalendarsTitle")}
          </span>
          <Badge className="h-4 gap-1 px-1 text-[11px]" size="sm" variant="secondary">
            <LockIcon className="size-2.5" />
            {t("tasks.agendaCalendarReadOnlyBadge")}
          </Badge>
        </div>
        {subscriptions.length === 0 ? (
          <EmptyState
            className="rounded-md px-2 py-2"
            density="compact"
            description={t("tasks.agendaCalendarsEmpty")}
            surface="dashed"
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            {subscriptions.map((sub) => (
              <div
                className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 px-2 py-1.5"
                data-agenda-subscription={sub.id}
                key={sub.id}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Popover>
                      <PopoverTrigger
                        render={
                          <button
                            aria-label={t("tasks.agendaColorModeLabel")}
                            className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/70 transition-transform duration-[var(--duration-micro)] hover:scale-110 disabled:cursor-not-allowed disabled:opacity-60"
                            data-agenda-swatch-trigger={sub.id}
                            disabled={readonly || updateMutation.isPending}
                            title={sub.color}
                            type="button"
                          />
                        }
                      >
                        <span
                          aria-hidden="true"
                          className="size-2.5 rounded-full"
                          style={{ backgroundColor: sub.color }}
                        />
                      </PopoverTrigger>
                      <PopoverPopup align="start" className="w-auto p-2">
                        <SubscriptionColorSwatches
                          current={sub.color}
                          disabled={readonly || updateMutation.isPending}
                          onSelect={(color) => handleRecolor(sub.id, color)}
                        />
                      </PopoverPopup>
                    </Popover>
                    <span className="truncate text-[11px] font-medium text-foreground">{sub.name}</span>
                  </div>
                  <div className="flex shrink-0 items-center">
                    <Switch
                      aria-label={sub.name}
                      checked={sub.enabled}
                      disabled={readonly || updateMutation.isPending}
                      onCheckedChange={(checked) => handleToggleEnabled(sub.id, checked === true)}
                    />
                    <Button
                      aria-label={t("tasks.agendaCalendarSyncTooltip")}
                      loading={refreshingId === sub.id}
                      onClick={() => void handleRefresh(sub.id)}
                      size="icon-xs"
                      title={t("tasks.agendaCalendarSyncTooltip")}
                      type="button"
                      variant="ghost"
                    >
                      <RefreshIcon className="size-3" />
                    </Button>
                    {!readonly ? (
                      <Button
                        aria-label={t("tasks.agendaCalendarDeleteAction")}
                        disabled={deleteMutation.isPending}
                        onClick={() => setPendingDeleteSub({ id: sub.id, name: sub.name })}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <TrashIcon className="size-3 text-muted-foreground hover:text-destructive-text" />
                      </Button>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1 pl-5.5 text-[11px] text-muted-foreground">
                  <span data-testid="calendar-subscription-last-synced">
                    {formatCalendarLastSynced(sub.lastSyncedAt, t)}
                  </span>
                </div>
                {sub.lastError ? (
                  <p className="truncate text-[11px] text-destructive-text" title={sub.lastError}>
                    {sub.lastError}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {!readonly ? (
          addOpen ? (
            <AddSubscriptionForm readonly={readonly} onCreated={() => setAddOpen(false)} />
          ) : (
            <Button onClick={() => setAddOpen(true)} size="xs" type="button" variant="outline">
              <PlusIcon className="size-3" />
              {t("tasks.agendaCalendarAdd")}
            </Button>
          )
        ) : null}
        <Button
          loading={copyingFeed}
          onClick={() => void handleCopyFeed()}
          size="xs"
          type="button"
          variant="ghost"
        >
          <CopyIcon className="size-3" />
          {t("tasks.agendaFeedCopyAction")}
        </Button>
      </div>
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("tasks.agendaCalendarDeleteConfirmDesc", {
          name: pendingDeleteSub?.name ?? "",
        })}
        destructive
        onConfirm={() => {
          if (!pendingDeleteSub || deleteMutation.isPending) return;
          void handleDelete(pendingDeleteSub.id)
            .then(() => setPendingDeleteSub(null))
            .catch(() => undefined);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteMutation.isPending) setPendingDeleteSub(null);
        }}
        open={pendingDeleteSub !== null}
        pending={deleteMutation.isPending}
        testId="calendar-subscription-delete-confirm"
        title={t("tasks.agendaCalendarDeleteConfirmTitle")}
      />
    </div>
  );
}
