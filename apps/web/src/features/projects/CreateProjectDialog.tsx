import {
  projectKeyPrefixSchema,
  type ProjectRecord,
  type ProjectStatus,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalFirstProjectMutations } from "@inkade/sdk/react";
import {
  Button,
  DatePicker,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SPACE_COLOR_NAMES,
  SpaceColorBadge,
  type SpaceColorName,
  Textarea,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  deriveProjectKeyPrefix,
  getProjectStatusLabelKey,
  PROJECT_STATUS_ORDER,
} from "./project-presenters.ts";

export interface CreateProjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
}

interface CreateProjectDraft {
  readonly name: string;
  readonly keyPrefix: string;
  readonly keyTouched: boolean;
  readonly spaceId: string;
  readonly status: ProjectStatus;
  readonly color: SpaceColorName;
  readonly startDate: string;
  readonly targetDate: string;
  readonly summary: string;
  readonly errorText: string | null;
}

function buildInitialDraft(spaceId: string): CreateProjectDraft {
  return {
    name: "",
    keyPrefix: "PRJ",
    keyTouched: false,
    spaceId,
    status: "planned",
    color: "indigo",
    startDate: "",
    targetDate: "",
    summary: "",
    errorText: null,
  };
}

function CreateProjectPrimaryFields({
  draft,
  activeSpaces,
  onPatch,
}: {
  readonly draft: CreateProjectDraft;
  readonly activeSpaces: readonly Space[];
  readonly onPatch: (patch: Partial<CreateProjectDraft>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className="text-xs font-medium text-foreground">{t("projects.nameLabel")}</span>
          <Input autoFocus data-testid="create-project-name" onChange={(e) => { const nextName = e.target.value; onPatch({ name: nextName, ...(draft.keyTouched ? {} : { keyPrefix: deriveProjectKeyPrefix(nextName) }) }); }} placeholder={t("projects.namePlaceholder")} size="sm" value={draft.name} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.keyPrefixLabel")}</span>
          <Input className="font-mono uppercase" data-testid="create-project-prefix" maxLength={8} onChange={(e) => onPatch({ keyTouched: true, keyPrefix: e.target.value.toUpperCase() })} size="sm" title={t("projects.keyPrefixHint")} value={draft.keyPrefix} />
        </label>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.spaceLabel")}</span>
          <Select onValueChange={(v) => v && onPatch({ spaceId: v })} value={draft.spaceId}>
            <SelectTrigger data-testid="create-project-space" size="sm">
              <SelectValue>{activeSpaces.find((s) => s.id === draft.spaceId)?.name ?? ""}</SelectValue>
            </SelectTrigger>
            <SelectPopup>{activeSpaces.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectPopup>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.statusLabel")}</span>
          <Select onValueChange={(v) => v && onPatch({ status: v })} value={draft.status}>
            <SelectTrigger data-testid="create-project-status" size="sm">
              <SelectValue>{t(getProjectStatusLabelKey(draft.status))}</SelectValue>
            </SelectTrigger>
            <SelectPopup>{PROJECT_STATUS_ORDER.map((s) => <SelectItem key={s} value={s}>{t(getProjectStatusLabelKey(s))}</SelectItem>)}</SelectPopup>
          </Select>
        </div>
      </div>
    </>
  );
}

function CreateProjectMetaFields({
  draft,
  onPatch,
}: {
  readonly draft: CreateProjectDraft;
  readonly onPatch: (patch: Partial<CreateProjectDraft>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.startDateLabel")}</span>
          <DatePicker ariaLabel={t("projects.startDateLabel")} onChange={(startDate) => onPatch({ startDate })} size="sm" testId="create-project-start-date" value={draft.startDate} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.targetDateLabel")}</span>
          <DatePicker ariaLabel={t("projects.targetDateLabel")} onChange={(targetDate) => onPatch({ targetDate })} size="sm" testId="create-project-target-date" value={draft.targetDate} />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-foreground">{t("projects.colorLabel")}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {SPACE_COLOR_NAMES.map((c) => (
            <button aria-label={c} aria-pressed={draft.color === c} className={`cursor-pointer rounded-md p-1 transition-opacity ${draft.color === c ? "ring-2 ring-primary ring-offset-1" : "opacity-75 hover:opacity-100"}`} key={c} onClick={() => onPatch({ color: c })} type="button">
              <SpaceColorBadge color={c} size="sm" />
            </button>
          ))}
        </div>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-foreground">{t("projects.summaryLabel")}</span>
        <Textarea data-testid="create-project-summary" onChange={(e) => onPatch({ summary: e.target.value })} placeholder={t("projects.summaryPlaceholder")} rows={3} value={draft.summary} />
      </label>
    </>
  );
}

function CreateProjectFormFields({
  draft,
  activeSpaces,
  onPatch,
}: {
  readonly draft: CreateProjectDraft;
  readonly activeSpaces: readonly Space[];
  readonly onPatch: (patch: Partial<CreateProjectDraft>) => void;
}): React.ReactElement {
  return (
    <DialogPanel className="flex flex-col gap-3">
      {draft.errorText ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text" role="alert">
          {draft.errorText}
        </p>
      ) : null}
      <CreateProjectPrimaryFields activeSpaces={activeSpaces} draft={draft} onPatch={onPatch} />
      <CreateProjectMetaFields draft={draft} onPatch={onPatch} />
    </DialogPanel>
  );
}

export function CreateProjectDialog({
  open,
  onOpenChange,
  spaces,
  defaultSpaceId,
  onCreated,
}: CreateProjectDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const projectMutations = useLocalFirstProjectMutations();
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const [draft, setDraft] = useState<CreateProjectDraft>(() =>
    buildInitialDraft(defaultSpaceId ?? activeSpaces[0]?.id ?? ""),
  );
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) {
      setDraft(buildInitialDraft(defaultSpaceId ?? activeSpaces[0]?.id ?? ""));
    }
  }, [activeSpaces, defaultSpaceId, open]);

  const patchDraft = (patch: Partial<CreateProjectDraft>): void => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      patchDraft({ errorText: t("validation.required") });
      return;
    }
    const prefixRes = projectKeyPrefixSchema.safeParse(draft.keyPrefix);
    if (!prefixRes.success) {
      patchDraft({ errorText: t("projects.keyPrefixInvalid") });
      return;
    }
    const targetSpace = activeSpaces.find((s) => s.id === draft.spaceId) ?? activeSpaces[0];
    if (!targetSpace) {
      patchDraft({ errorText: t("validation.required") });
      return;
    }
    patchDraft({ errorText: null });
    try {
      const res = await projectMutations.create.mutateAsync({
        input: {
          spaceId: targetSpace.id,
          name: trimmedName,
          keyPrefix: prefixRes.data,
          status: draft.status,
          color: draft.color,
          summary: draft.summary.trim(),
          startDate: draft.startDate.trim() || null,
          targetDate: draft.targetDate.trim() || null,
        },
      });
      inkadeNotifier.success(t("projects.createdToast", { name: trimmedName }));
      onOpenChange(false);
      if (res.project) onCreated?.(res.project);
    } catch (err) {
      inkadeNotifier.error(t("projects.createFailed"), err);
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-lg" data-testid="create-project-dialog">
        <form onSubmit={(e) => void handleSubmit(e)}>
          <DialogHeader>
            <DialogTitle>{t("projects.createTitle")}</DialogTitle>
            <DialogDescription>{t("projects.createDesc")}</DialogDescription>
          </DialogHeader>
          <CreateProjectFormFields activeSpaces={activeSpaces} draft={draft} onPatch={patchDraft} />
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
              {t("common.cancel")}
            </Button>
            <Button data-testid="create-project-submit" loading={projectMutations.create.isPending} size="sm" type="submit">
              {t("projects.createSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
