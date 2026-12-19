import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
} from "@inkade/ui";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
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
import { useRef } from "react";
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

/**
 * Mode selector segmented switch using `@inkade/ui` `SegmentedControl`
 * with built-in animated glide indicator and `aria-pressed` semantics.
 */
export function QuickCaptureModeTabs(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const tabsRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(tabsRef);

  return (
    <SegmentedControl
      className="inkade-scroll-fade-x min-w-0 max-w-full overflow-x-auto scroll-px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="quick-capture-mode-tabs"
      ref={tabsRef}
      size="sm"
    >
      {QUICK_CAPTURE_MODES.map((mode) => (
        <SegmentedControlItem
          data-mode={mode}
          key={mode}
          onClick={() => actions.selectMode(mode)}
          pressed={draft.mode === mode}
        >
          {t(MODE_LABEL_KEYS[mode])}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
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
          <Badge className="font-mono font-semibold tabular-nums" data-testid="quick-capture-attach-count" size="sm" variant="info">
            {attachCount}
          </Badge>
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
            closeOnClick
            data-state={draft.markForAde ? "active" : undefined}
            data-testid="quick-capture-ade-menu-item"
            onClick={() =>
              draft.form.setValue("markForAde", !draft.markForAde, { shouldDirty: true })
            }
          >
            <SparklesIcon className={cn(draft.markForAde && "text-primary")} />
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
  const formatShortcut = useShortcutDisplayFormatter();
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
            <MenuShortcut><Kbd>{formatShortcut("Mod+Enter")}</Kbd></MenuShortcut>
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
