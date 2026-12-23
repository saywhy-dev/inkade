import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateCalendarSubscriptionMutation } from "@inkade/client-runtime";
import { Button, InlineCallout, Input, presentUserFacingError } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

export function AddSubscriptionForm({
  readonly,
  onCreated,
}: {
  readonly readonly: boolean;
  readonly onCreated: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const createMutation = useCreateCalendarSubscriptionMutation();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [inlineError, setInlineError] = useState<string | null>(null);

  if (readonly) return null;

  const handleAdd = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || !trimmedUrl) return;
    setInlineError(null);
    try {
      const res = await createMutation.mutateAsync({ name: trimmedName, url: trimmedUrl });
      if (res.subscription.lastError) {
        presentUserFacingError(res.subscription.lastError, {
          notifier: inkadeNotifier,
          title: t("tasks.agendaCalendarActionFailed"),
          fallbackDescription: t("errors.unknown"),
        });
      } else {
        inkadeNotifier.success(t("tasks.agendaCalendarAddedToast", { count: res.syncedCount }));
      }
      setName("");
      setUrl("");
      onCreated();
    } catch (error) {
      const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
      if (/private or reserved|loopback|local network|ssrf/i.test(message)) {
        setInlineError(t("tasks.agendaSsrfHint"));
      } else {
        presentUserFacingError(error, {
          notifier: inkadeNotifier,
          title: t("tasks.agendaCalendarActionFailed"),
          fallbackDescription: t("errors.unknown"),
          isWriteOperation: true,
        });
      }
    }
  };

  return (
    <form
      className="flex flex-col gap-1.5 border-t border-border/60 pt-2"
      onKeyDown={(event) => {
        if (event.key === "Enter" && isImeReactKeyEvent(event)) event.preventDefault();
      }}
      onSubmit={(event) => void handleAdd(event)}
    >
      <Input
        onChange={(event) => setName(event.target.value)}
        placeholder={t("tasks.agendaCalendarNamePlaceholder")}
        size="xs"
        value={name}
      />
      <Input
        onChange={(event) => {
          setUrl(event.target.value);
          if (inlineError) setInlineError(null);
        }}
        placeholder={t("tasks.agendaCalendarUrlPlaceholder")}
        size="xs"
        type="url"
        value={url}
      />
      <Button disabled={!name.trim() || !url.trim() || createMutation.isPending} size="xs" type="submit">
        {t("tasks.agendaCalendarAdd")}
      </Button>
      {inlineError ? (
        <InlineCallout className="px-2 py-1.5" role="alert" tone="warning">
          {inlineError}
        </InlineCallout>
      ) : null}
    </form>
  );
}
