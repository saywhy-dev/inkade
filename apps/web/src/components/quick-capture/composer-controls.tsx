import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
  Switch,
} from "@inkade/ui";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  HashtagIcon,
  Link2Icon,
  MaximizeIcon,
  MicrophoneAltIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  ComposerChip,
  DocKindChip,
  PriorityChip,
  ProjectChip,
  ScheduleChip,
  SpaceChip,
  TemplateChip,
} from "./composer-chips.tsx";
import {
  useQuickCaptureActions,
  useQuickCaptureAttachments,
  useQuickCaptureDraft,
} from "./quick-capture-context.tsx";
import {
  QUICK_CAPTURE_MODES,
  type QuickCaptureMode,
} from "./quick-capture-types.ts";

const MODE_LABEL_KEYS = {
  note: "composer.tabNote",
  task: "composer.tabTask",
  daily: "composer.tabDaily",
  /** E2E contract (`inbox-clipper-scope.spec.ts`) looks up a tab literally named "保存到 Inbox". */
  inbox: "dialogs.saveToInbox",
} as const;

interface TabRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Mode selector tabs with a smooth CSS-transform active pill (`--duration-fast` + `--ease-smooth-out`)
 * preserving `role="tablist"` / `role="tab"` / `aria-selected` contracts.
 */
export function QuickCaptureModeTabs(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const listRef = useRef<HTMLDivElement | null>(null);
  const [indicator, setIndicator] = useState<TabRect | null>(null);

  const measureActiveTab = useCallback(() => {
    const container = listRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>(`[data-mode="${draft.mode}"]`);
    if (!activeBtn) {
      setIndicator(null);
      return;
    }
    const width = activeBtn.offsetWidth;
    const height = activeBtn.offsetHeight;
    if (width <= 0 || height <= 0) {
      setIndicator(null);
      return;
    }
    const next: TabRect = { left: activeBtn.offsetLeft, top: activeBtn.offsetTop, width, height };
    setIndicator((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
  }, [draft.mode]);

  useLayoutEffect(() => {
    measureActiveTab();
    const container = listRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureActiveTab);
    observer.observe(container);
    return () => observer.disconnect();
  }, [measureActiveTab]);

  return (
    <div
      className="relative flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted/45 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="quick-capture-mode-tabs"
      ref={listRef}
      role="tablist"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 z-0 rounded-md bg-muted/80 shadow-[var(--elevation-control)] transition-[transform,width,height,opacity] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] motion-reduce:transition-none"
        data-slot="quick-capture-tab-indicator"
        style={{
          transform: indicator
            ? `translate3d(${indicator.left}px, ${indicator.top}px, 0)`
            : "translate3d(0, 0, 0)",
          width: indicator ? `${indicator.width}px` : "0px",
          height: indicator ? `${indicator.height}px` : "0px",
          opacity: indicator ? 1 : 0,
        }}
      />
      {QUICK_CAPTURE_MODES.map((mode) => {
        const active = draft.mode === mode;
        const inactiveClass =
          "inline-flex relative z-1 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-normal text-muted-foreground transition-colors duration-[var(--duration-quick)] hover:bg-muted/40 hover:text-foreground";
        const activeClass = cn(
          "inline-flex relative z-1 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-foreground transition-colors duration-[var(--duration-quick)]",
          indicator ? "bg-transparent" : "bg-muted/70",
        );
        return (
          <button
            aria-selected={active}
            className={active ? activeClass : inactiveClass}
            data-mode={mode}
            key={mode}
            onClick={() => actions.selectMode(mode)}
            role="tab"
            type="button"
          >
            {t(MODE_LABEL_KEYS[mode])}
          </button>
        );
      })}
    </div>
  );
}

export function ComposerCreateMoreToggle(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-1.5" htmlFor="quick-capture-create-more">
      <Switch
        aria-label={t("composer.createMore")}
        checked={draft.createMore}
        className="origin-left scale-[0.85]"
        id="quick-capture-create-more"
        onCheckedChange={actions.toggleCreateMore}
      />
      <span className="truncate text-xs font-normal text-muted-foreground transition-colors hover:text-foreground">
        {t("composer.createMore")}
      </span>
    </label>
  );
}

function ChipBarTrailingControls({
  voiceOpen,
  onToggleVoice,
}: {
  readonly voiceOpen: boolean;
  readonly onToggleVoice: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const attachments = useQuickCaptureAttachments();
  const actions = useQuickCaptureActions();
  const attachCount = attachments.items.length;

  return (
    <div className="ml-0.5 flex items-center gap-0.5">
      <Button
        aria-label={t("composer.attachAnyFile")}
        data-testid="quick-capture-attach-btn"
        onClick={() => actions.attachInputRef.current?.click()}
        size={attachCount > 0 ? "xs" : "icon-xs"}
        title={t("composer.attachAnyFile")}
        type="button"
        variant={attachCount > 0 ? "secondary" : "ghost"}
      >
        <PaperclipIcon />
        {attachCount > 0 ? (
          <span
            className="rounded-full bg-primary/15 px-1 font-mono text-[10px] font-semibold leading-tight text-primary tabular-nums"
            data-testid="quick-capture-attach-count"
          >
            {attachCount}
          </span>
        ) : null}
      </Button>
      <Button
        aria-label={t("voice.quickCaptureVoiceBtn")}
        aria-pressed={voiceOpen}
        data-testid="quick-capture-voice-toggle"
        onClick={onToggleVoice}
        size="icon-xs"
        title={t("voice.quickCaptureVoiceBtn")}
        type="button"
        variant={voiceOpen ? "secondary" : "ghost"}
      >
        <MicrophoneAltIcon />
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("common.moreActions")}
              data-testid="quick-capture-more-actions"
              size="icon-xs"
              title={t("common.moreActions")}
              type="button"
              variant={draft.markForAde ? "secondary" : "ghost"}
            />
          }
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="start" side="top">
          <MenuItem
            aria-checked={draft.markForAde}
            onClick={() =>
              draft.form.setValue("markForAde", !draft.markForAde, { shouldDirty: true })
            }
          >
            <SparklesIcon />
            <span className="flex-1">{t("composer.adeChip")}</span>
            {draft.markForAde ? <CheckIcon className="size-3.5 text-primary" /> : null}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function QuickCaptureChipBar({
  selectedSpaceId,
  tagsFieldVisible,
  urlFieldVisible,
  voiceOpen,
  onToggleVoice,
}: {
  readonly selectedSpaceId: SpaceId;
  readonly tagsFieldVisible: boolean;
  readonly urlFieldVisible: boolean;
  readonly voiceOpen: boolean;
  readonly onToggleVoice: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const isTaskMode = draft.mode === "task";
  const isNoteMode = draft.mode === "note";

  return (
    <div className="flex flex-wrap items-center gap-1">
      {isNoteMode || isTaskMode ? <SpaceChip selectedSpaceId={selectedSpaceId} /> : null}
      {isTaskMode ? (
        <>
          <ProjectChip />
          <ScheduleChip />
          <PriorityChip />
        </>
      ) : null}
      {isNoteMode ? (
        <>
          <DocKindChip />
          {draft.composerTemplates.length > 0 ? <TemplateChip /> : null}
        </>
      ) : null}
      {draft.mode === "daily" ? (
        <ComposerChip
          active={draft.captureAsTodo || draft.markForAde}
          ariaPressed={draft.captureAsTodo}
          icon={<CheckSquareIcon />}
          label={t("dialogs.captureAsTodoLabel")}
          onClick={() => draft.form.setValue("captureAsTodo", !draft.captureAsTodo, { shouldDirty: true })}
        />
      ) : null}
      <ComposerChip
        active={tagsFieldVisible}
        ariaPressed={tagsFieldVisible}
        icon={<HashtagIcon />}
        label={t("dialogs.addTagsToggle")}
        onClick={() => actions.setShowTagsField((prev) => !prev)}
      />
      <ComposerChip
        active={urlFieldVisible}
        ariaPressed={urlFieldVisible}
        icon={<Link2Icon />}
        label={t("dialogs.addLinkToggle")}
        onClick={() => actions.setShowUrlField((prev) => !prev)}
      />
      <ChipBarTrailingControls onToggleVoice={onToggleVoice} voiceOpen={voiceOpen} />
    </div>
  );
}

function ComposerSubmitLabel({ mode }: { readonly mode: QuickCaptureMode }): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (mode === "task") return <span>{t("composer.createTask")}</span>;
  if (mode === "daily") return <span>{t("dialogs.writeToDaily")}</span>;
  if (mode === "inbox") return <span>{t("dialogs.saveToInboxBtn")}</span>;
  return <span>{t("composer.create")}</span>;
}

/** Primary create action plus create & open / dispatch / expand verbs + brief created confirmation. */
export function ComposerSplitButton(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const attachments = useQuickCaptureAttachments();
  const actions = useQuickCaptureActions();
  const canDispatch = draft.mode !== "daily";
  const canExpandToFullDraft = draft.mode === "note";
  const disabled = attachments.uploading || attachments.importingPdf;

  return (
    <div className="flex shrink-0 items-stretch" data-testid="quick-capture-split-button">
      <Button
        className="rounded-r-none px-3 transition-colors duration-[var(--duration-quick)]"
        data-created={draft.createdFeedback ? "true" : undefined}
        disabled={disabled}
        loading={draft.submitPending}
        size="sm"
        type="submit"
      >
        {draft.createdFeedback ? (
          <span>{t("composer.createdCheckmark")}</span>
        ) : (
          <ComposerSubmitLabel mode={draft.mode} />
        )}
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("composer.moreActions")}
              className="rounded-l-none border-l border-primary-foreground/20 px-1.5"
              disabled={disabled}
              size="sm"
              title={t("composer.moreActions")}
              type="button"
            />
          }
        >
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuItem onClick={() => void actions.handleCreateIntent("create")}>
            <ComposerSubmitLabel mode={draft.mode} />
            <MenuShortcut><Kbd>⌘⏎</Kbd></MenuShortcut>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => void actions.handleCreateIntent("open")}>
            <ArrowUpRightIcon />
            <span>{t("composer.createAndOpen")}</span>
          </MenuItem>
          {canDispatch ? (
            <MenuItem onClick={() => void actions.handleCreateIntent("dispatch")}>
              <SparklesIcon />
              <span>{t("composer.createAndDispatch")}</span>
            </MenuItem>
          ) : null}
          {canExpandToFullDraft ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={actions.handleExpandToFullDraft}>
                <MaximizeIcon />
                <span>{t("dialogs.expandToFullDraft")}</span>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );
}
