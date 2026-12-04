import type { CalendarSubId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateCalendarSubscriptionMutation,
  useDeleteCalendarSubscriptionMutation,
  useInkadeCalendarSubscriptions,
  useRefreshCalendarSubscriptionMutation,
  useUpdateCalendarSubscriptionMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  cn,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Switch,
} from "@inkade/ui";
import { GlobeIcon } from "@solar-icons/react/linear/globe";
import { LockIcon } from "@solar-icons/react/linear/lock";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

interface SubscriptionItemProps {
  readonly id: CalendarSubId;
  readonly name: string;
  readonly color: string;
  readonly enabled: boolean;
  readonly lastError?: string | null | undefined;
  readonly readonly: boolean;
  readonly updatePending: boolean;
  readonly deletePending: boolean;
  readonly refreshing: boolean;
  readonly onToggleEnabled: (id: CalendarSubId, enabled: boolean) => void;
  readonly onRefresh: (id: CalendarSubId) => void;
  readonly onDelete: (id: CalendarSubId) => void;
}

function CalendarSubscriptionRow({
  id,
  name,
  color,
  enabled,
  lastError,
  readonly,
  updatePending,
  deletePending,
  refreshing,
  onToggleEnabled,
  onRefresh,
  onDelete,
}: SubscriptionItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          <span className="truncate text-xs font-medium text-foreground">{name}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Switch aria-label={name} checked={enabled} disabled={readonly || updatePending} onCheckedChange={(checked) => onToggleEnabled(id, checked)} />
          <Button aria-label={t("tasks.agendaCalendarSyncTooltip")} disabled={refreshing} onClick={() => onRefresh(id)} size="icon-xs" title={t("tasks.agendaCalendarSyncTooltip")} variant="ghost">
            <RefreshIcon className={cn("size-3", refreshing && "animate-spin")} />
          </Button>
          {!readonly && (
            <Button aria-label={t("tasks.agendaCalendarRemovedToast")} disabled={deletePending} onClick={() => onDelete(id)} size="icon-xs" variant="ghost">
              <TrashBinMinimalisticIcon className="size-3 text-muted-foreground hover:text-destructive" />
            </Button>
          )}
        </div>
      </div>
      {lastError && <p className="truncate text-[10px] text-destructive" title={lastError}>{lastError}</p>}
    </div>
  );
}

function AddCalendarSubscriptionForm({
  readonly,
  onCreated,
}: {
  readonly readonly: boolean;
  readonly onCreated?: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const createMutation = useCreateCalendarSubscriptionMutation();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [inlineError, setInlineError] = useState<string | null>(null);

  if (readonly) return null;

  const handleAdd = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || !trimmedUrl) return;
    setInlineError(null);
    try {
      const res = await createMutation.mutateAsync({ name: trimmedName, url: trimmedUrl });
      inkadeNotifier.success(t("tasks.agendaCalendarAddedToast", { count: res.syncedCount }));
      setName("");
      setUrl("");
      onCreated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
      if (/private or reserved|loopback|local network|ssrf/i.test(msg)) setInlineError(t("tasks.agendaSsrfHint"));
      else inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), err);
    }
  };

  return (
    <form className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5" onSubmit={(e) => void handleAdd(e)}>
      <Input onChange={(e) => setName(e.target.value)} placeholder={t("tasks.agendaCalendarNamePlaceholder")} size="sm" value={name} />
      <div className="flex items-center gap-1.5">
        <Input
          className="min-w-0 flex-1"
          onChange={(e) => {
            setUrl(e.target.value);
            if (inlineError) setInlineError(null);
          }}
          placeholder={t("tasks.agendaCalendarUrlPlaceholder")}
          size="sm"
          type="url"
          value={url}
        />
        <Button disabled={!name.trim() || !url.trim() || createMutation.isPending} size="xs" type="submit">
          {t("tasks.agendaCalendarAdd")}
        </Button>
      </div>
      {inlineError && (
        <p className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300" role="alert">
          {inlineError}
        </p>
      )}
    </form>
  );
}

export interface CalendarSubscriptionsPopoverProps {
  readonly readonly: boolean;
}

export function CalendarSubscriptionsPopover({
  readonly,
}: CalendarSubscriptionsPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const subscriptionsQuery = useInkadeCalendarSubscriptions();
  const updateMutation = useUpdateCalendarSubscriptionMutation();
  const deleteMutation = useDeleteCalendarSubscriptionMutation();
  const refreshMutation = useRefreshCalendarSubscriptionMutation();
  const [refreshingId, setRefreshingId] = useState<CalendarSubId | null>(null);

  const subscriptions = subscriptionsQuery.data ?? [];
  const enabledCount = subscriptions.filter((sub) => sub.enabled).length;

  const handleRefresh = async (id: CalendarSubId): Promise<void> => {
    setRefreshingId(id);
    try {
      const res = await refreshMutation.mutateAsync(id);
      inkadeNotifier.success(t("tasks.agendaCalendarRefreshedToast", { count: res.syncedCount }));
    } catch (err) {
      inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), err);
    } finally {
      setRefreshingId(null);
    }
  };

  const handleDelete = async (id: CalendarSubId): Promise<void> => {
    try {
      await deleteMutation.mutateAsync(id);
      inkadeNotifier.success(t("tasks.agendaCalendarRemovedToast"));
    } catch (err) {
      inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), err);
    }
  };

  const handleToggleEnabled = (id: CalendarSubId, enabled: boolean): void => {
    void updateMutation
      .mutateAsync({ subscriptionId: id, input: { enabled } })
      .catch((err: unknown) => inkadeNotifier.error(t("tasks.agendaCalendarActionFailed"), err));
  };

  return (
    <Popover>
      <PopoverTrigger render={<Button className="gap-1.5" data-testid="agenda-calendars-trigger" size="xs" variant="outline" />}>
        <GlobeIcon className="size-3.5 text-muted-foreground" />
        <span>{t("tasks.agendaCalendarsButton")}</span>
        {enabledCount > 0 && <Badge className="h-4 px-1 font-mono text-[10px] tabular-nums" size="sm" variant="secondary">{enabledCount}</Badge>}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-80 p-3">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">{t("tasks.agendaCalendarsTitle")}</span>
            <Badge className="h-4 gap-1 px-1.5 text-[10px]" size="sm" variant="secondary">
              <LockIcon className="size-2.5" />
              <span>{t("tasks.agendaCalendarReadOnlyBadge")}</span>
            </Badge>
          </div>
          {subscriptions.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border/70 px-3 py-3 text-center text-xs text-muted-foreground">
              {t("tasks.agendaCalendarsEmpty")}
            </p>
          ) : (
            <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
              {subscriptions.map((sub) => (
                <CalendarSubscriptionRow
                  color={sub.color}
                  deletePending={deleteMutation.isPending}
                  enabled={sub.enabled}
                  id={sub.id}
                  key={sub.id}
                  lastError={sub.lastError}
                  name={sub.name}
                  onDelete={(id) => void handleDelete(id)}
                  onRefresh={(id) => void handleRefresh(id)}
                  onToggleEnabled={handleToggleEnabled}
                  readonly={readonly}
                  refreshing={refreshingId === sub.id}
                  updatePending={updateMutation.isPending}
                />
              ))}
            </div>
          )}
          <AddCalendarSubscriptionForm readonly={readonly} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
