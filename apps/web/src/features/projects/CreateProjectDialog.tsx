import {
  asSpaceId,
  PROJECT_STATUSES,
  projectKeyPrefixSchema,
  PROPERTY_OPTION_COLORS,
  type ProjectRecord,
  type ProjectStatus,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalFirstProjectMutations } from "@inkade/client-runtime";
import {
  Button,
  cn,
  DatePicker,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SPACE_COLOR_NAMES,
  SPACE_COLOR_PALETTE,
  type SpaceColorName,
  Textarea,
} from "@inkade/ui";
import { CheckIcon, ChevronDownIcon, SlidersHorizontalIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DraftDiscardCallout, useDraftCloseGuard } from "../../components/quick-capture/quick-capture-surface.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { SpacePicker } from "../shell/pickers/SpacePicker.tsx";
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
  readonly spaceLocked?: boolean | undefined;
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
    status: PROJECT_STATUSES.byKey.Planned,
    color: PROPERTY_OPTION_COLORS.byKey.Indigo,
    startDate: "",
    targetDate: "",
    summary: "",
    errorText: null,
  };
}

function hasProjectDraftContent(draft: CreateProjectDraft): boolean {
  return Boolean(
    draft.name.trim() ||
      draft.summary.trim() ||
      draft.startDate ||
      draft.targetDate ||
      draft.keyTouched ||
      draft.color !== PROPERTY_OPTION_COLORS.byKey.Indigo ||
      draft.status !== PROJECT_STATUSES.byKey.Planned,
  );
}

function AdvancedProjectSettings({
  draft,
  activeSpaces,
  spaceLocked,
  open,
  onPatch,
}: {
  readonly draft: CreateProjectDraft;
  readonly activeSpaces: readonly Space[];
  readonly spaceLocked: boolean;
  readonly open: boolean;
  readonly onPatch: (patch: Partial<CreateProjectDraft>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (!open) return <div hidden data-testid="create-project-advanced" />;
  return (
    <div className="flex flex-col gap-3" data-testid="create-project-advanced">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.keyPrefixLabel")}</span>
          <Input className="font-mono uppercase" data-testid="create-project-prefix" maxLength={8} onChange={(e) => onPatch({ keyTouched: true, keyPrefix: e.target.value.toUpperCase() })} size="sm" title={t("projects.keyPrefixHint")} value={draft.keyPrefix} />
        </label>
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
      {!spaceLocked ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{t("projects.spaceLabel")}</span>
          <SpacePicker
            ariaLabel={t("projects.spaceLabel")}
            className="w-full"
            onChange={(nextSpaceId) => onPatch({ spaceId: nextSpaceId })}
            size="sm"
            spaces={activeSpaces}
            testId="create-project-space"
            value={draft.spaceId ? asSpaceId(draft.spaceId) : null}
          />
        </div>
      ) : null}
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
          {SPACE_COLOR_NAMES.map((c) => {
            const swatch = SPACE_COLOR_PALETTE[c];
            const selected = draft.color === c;
            return (
              <button
                aria-label={c}
                aria-pressed={selected}
                className={cn(
                  "relative inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-transparent transition-transform duration-[var(--duration-quick)] hover:scale-108 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  swatch.dotBg,
                  selected && "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background",
                )}
                key={c}
                onClick={() => onPatch({ color: c })}
                type="button"
              >
                {selected ? <CheckIcon className="size-3 text-white drop-shadow-xs" /> : null}
              </button>
            );
          })}
        </div>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-foreground">{t("projects.summaryLabel")}</span>
        <Textarea data-testid="create-project-summary" onChange={(e) => onPatch({ summary: e.target.value })} placeholder={t("projects.summaryPlaceholder")} rows={3} value={draft.summary} />
      </label>
    </div>
  );
}


function CreateProjectForm({
  activeSpaces,
  advancedOpen,
  draft,
  onPatch,
  onToggleAdvanced,
  spaceLocked,
}: {
  readonly activeSpaces: readonly Space[];
  readonly advancedOpen: boolean;
  readonly draft: CreateProjectDraft;
  readonly onPatch: (patch: Partial<CreateProjectDraft>) => void;
  readonly onToggleAdvanced: () => void;
  readonly spaceLocked: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
          <DialogPanel className="flex flex-col gap-3">
            {draft.errorText ? (
              <InlineCallout className="px-2.5 py-1.5" role="alert" tone="danger">
                {draft.errorText}
              </InlineCallout>
            ) : null}
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-48 flex-1 flex-col gap-1">
                <span className="text-xs font-medium text-foreground">{t("projects.nameLabel")}</span>
                <Input autoFocus data-testid="create-project-name" onChange={(e) => { const nextName = e.target.value; onPatch({ name: nextName, ...(draft.keyTouched ? {} : { keyPrefix: deriveProjectKeyPrefix(nextName) }) }); }} placeholder={t("projects.namePlaceholder")} size="sm" value={draft.name} />
              </label>
              {!spaceLocked ? (
                <div className="flex w-44 flex-col gap-1">
                  <span className="text-xs font-medium text-foreground">{t("projects.spaceLabel")}</span>
                  <SpacePicker
                    ariaLabel={t("projects.spaceLabel")}
                    className="w-full"
                    onChange={(nextSpaceId) => onPatch({ spaceId: nextSpaceId })}
                    size="sm"
                    spaces={activeSpaces}
                    testId="create-project-space"
                    value={draft.spaceId ? asSpaceId(draft.spaceId) : null}
                  />
                </div>
              ) : null}
            </div>
            <Button
              aria-expanded={advancedOpen}
              className="self-start"
              data-testid="create-project-advanced-toggle"
              onClick={onToggleAdvanced}
              size="xs"
              type="button"
              variant="ghost"
            >
              <SlidersHorizontalIcon className="size-3.5" />
              <span>{t("projects.moreSettings")}</span>
              <ChevronDownIcon className={cn("size-3 transition-transform", advancedOpen && "rotate-180")} />
            </Button>
            <AdvancedProjectSettings
              activeSpaces={activeSpaces}
              draft={draft}
              onPatch={onPatch}
              open={advancedOpen}
              spaceLocked={spaceLocked}
            />
          </DialogPanel>
  );
}

export function CreateProjectDialog({
  open,
  onOpenChange,
  spaces,
  defaultSpaceId,
  spaceLocked = false,
  onCreated,
}: CreateProjectDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const projectMutations = useLocalFirstProjectMutations();
  const activeSpaces = useMemo(() => spaces.filter((s) => s.archivedAt === null), [spaces]);
  const [draft, setDraft] = useState<CreateProjectDraft>(() =>
    buildInitialDraft(defaultSpaceId ?? activeSpaces[0]?.id ?? ""),
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const prevOpenRef = useRef(false);
  const resetProjectDraft = (): void => {
    setDraft(buildInitialDraft(defaultSpaceId ?? activeSpaces[0]?.id ?? ""));
    setAdvancedOpen(false);
  };
  const guard = useDraftCloseGuard(
    open && hasProjectDraftContent(draft),
    onOpenChange,
    {
      open,
      persistDraft: false,
      busy: projectMutations.create.isPending,
      onDiscard: resetProjectDraft,
    },
  );

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) {
      setDraft(buildInitialDraft(defaultSpaceId ?? activeSpaces[0]?.id ?? ""));
      setAdvancedOpen(false);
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
    if (draft.keyTouched) {
      const prefixRes = projectKeyPrefixSchema.safeParse(draft.keyPrefix);
      if (!prefixRes.success) {
        patchDraft({ errorText: t("projects.keyPrefixInvalid") });
        return;
      }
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
          ...(draft.keyTouched ? { keyPrefix: draft.keyPrefix } : {}),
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
    <Dialog onOpenChange={guard.handleOpenChange} open={open}>
      <DialogPopup
        className="max-w-lg"
        data-testid="create-project-dialog"
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") guard.markEscape();
        }}
      >
        <form
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
          }}
          onSubmit={(e) => void handleSubmit(e)}
        >
          <DialogHeader>
            <DialogTitle>{t("projects.createTitle")}</DialogTitle>
            <DialogDescription>{t("projects.createDesc")}</DialogDescription>
          </DialogHeader>
          <CreateProjectForm
            activeSpaces={activeSpaces}
            advancedOpen={advancedOpen}
            draft={draft}
            onPatch={patchDraft}
            onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
            spaceLocked={spaceLocked}
          />
          <DraftDiscardCallout
            className="mx-6"
            guard={guard}
            testId="create-project-discard-callout"
          />
          <DialogFooter>
            <Button disabled={guard.busy} onClick={() => guard.handleOpenChange(false)} size="sm" type="button" variant="outline">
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
