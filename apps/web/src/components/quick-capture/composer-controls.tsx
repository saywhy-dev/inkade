import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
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
import { useUserPreferences } from "../../features/shell/preferences-store.ts";
import {
  ArrowUpRightIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  HashtagIcon,
  Link2Icon,
  MaximizeIcon,
  MicrophoneAltIcon,
  PaperclipIcon,
  PlusIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import {
  ComposerChip,
  DestinationChip,
  DocKindChip,
  PriorityChip,
  ProjectChip,
  ScheduleChip,
  SpaceChip,
  TemplateChip,
} from "./composer-chips.tsx";
import {
  QuickCaptureDisclosure,
  useQuickCaptureActions,
  useQuickCaptureAttachments,
  useQuickCaptureDraft,
} from "./quick-capture-context.tsx";
import {
  QUICK_CAPTURE_INTENTS,
  type QuickCaptureDestination,
  type QuickCaptureIntent,
} from "./quick-capture-types.ts";
import {
  DOCUMENT_KINDS,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS as CORE_QUICK_CAPTURE_INTENTS,
} from "@inkade/core";

const INTENT_LABEL_KEYS = {
  note: "composer.intentNote",
  task: "composer.intentTask",
} as const;

/**
 * Top-level 2-intent segmented switch (`记一笔` / `建待办`) using `@inkade/ui`
 * `SegmentedControl` with built-in animated glide indicator and `aria-pressed` semantics.
 */
export function QuickCaptureIntentTabs(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const tabsRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(tabsRef);

  return (
    <SegmentedControl
      className="inkade-scroll-fade-x min-w-0 max-w-full overflow-x-auto scroll-px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="quick-capture-intent-tabs"
      ref={tabsRef}
      size="sm"
    >
      {QUICK_CAPTURE_INTENTS.map((intent) => (
        <SegmentedControlItem
          data-intent={intent}
          key={intent}
          onClick={() => actions.selectIntent(intent)}
          pressed={draft.intent === intent}
        >
          {t(INTENT_LABEL_KEYS[intent])}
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
    </div>
  );
}

function countActiveSecondaryProps(
  draft: ReturnType<typeof useQuickCaptureDraft>,
): number {
  let count = 0;
  if (draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Task) {
    return count;
  }
  if (draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Space && draft.docKind === DOCUMENT_KINDS.byKey.Outline) count += 1;
  if (draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily && draft.captureAsTodo) count += 1;
  return count;
}

export function QuickCaptureChipBar({
  selectedSpaceId,
  tagsFieldVisible,
  urlFieldVisible,
  moreOpen,
  onToggleMore,
  voiceOpen,
  onToggleVoice,
}: {
  readonly selectedSpaceId: SpaceId;
  readonly tagsFieldVisible: boolean;
  readonly urlFieldVisible: boolean;
  readonly moreOpen: boolean;
  readonly onToggleMore: () => void;
  readonly voiceOpen: boolean;
  readonly onToggleVoice: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const draft = useQuickCaptureDraft();
  const actions = useQuickCaptureActions();
  const isTask = draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Task;
  const isSpaceNote =
    draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Note &&
    draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Space;
  const isDailyNote =
    draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Note &&
    draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily;
  const hasSecondaryItems = isSpaceNote || isDailyNote;
  const activeSecondaryCount = countActiveSecondaryProps(draft);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {isTask ? (
          <>
            <SpaceChip selectedSpaceId={selectedSpaceId} />
            <ScheduleChip />
            <PriorityChip />
            <ProjectChip />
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
          </>
        ) : (
          <>
            <DestinationChip />
            {isSpaceNote ? <SpaceChip selectedSpaceId={selectedSpaceId} /> : null}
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
          </>
        )}
        {hasSecondaryItems ? (
          <Button
            aria-expanded={moreOpen}
            data-testid="quick-capture-more-props-toggle"
            onClick={onToggleMore}
            size="xs"
            type="button"
            variant={moreOpen || activeSecondaryCount > 0 ? "secondary" : "ghost"}
          >
            <PlusIcon className="size-3" />
            <span>{t("composer.moreProperties")}</span>
            {!moreOpen && activeSecondaryCount > 0 ? (
              <Badge className="font-mono font-semibold tabular-nums" size="sm" variant="info">
                {activeSecondaryCount}
              </Badge>
            ) : null}
          </Button>
        ) : null}
        <ChipBarTrailingControls onToggleVoice={onToggleVoice} voiceOpen={voiceOpen} />
      </div>
      {hasSecondaryItems ? (
        <QuickCaptureDisclosure open={moreOpen} testId="quick-capture-more-props-row">
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {isSpaceNote ? (
              <>
                <DocKindChip />
                {draft.composerTemplates.length > 0 ? <TemplateChip /> : null}
              </>
            ) : null}
            {isDailyNote ? (
              <ComposerChip
                active={draft.captureAsTodo}
                ariaPressed={draft.captureAsTodo}
                icon={<CheckSquareIcon />}
                label={t("dialogs.captureAsTodoLabel")}
                onClick={() => draft.form.setValue("captureAsTodo", !draft.captureAsTodo, { shouldDirty: true })}
              />
            ) : null}
          </div>
        </QuickCaptureDisclosure>
      ) : null}
    </div>
  );
}

function ComposerSubmitLabel({
  intent,
  destination,
}: {
  readonly intent: QuickCaptureIntent;
  readonly destination: QuickCaptureDestination;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Task) return <span>{t("composer.createTask")}</span>;
  if (destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily) return <span>{t("dialogs.writeToDaily")}</span>;
  if (destination === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox) return <span>{t("dialogs.saveToInboxBtn")}</span>;
  return <span>{t("composer.create")}</span>;
}

/** Primary create action plus create & open / dispatch / expand verbs + brief created confirmation. */
export function ComposerSplitButton(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const formatShortcut = useShortcutDisplayFormatter();
  const draft = useQuickCaptureDraft();
  const attachments = useQuickCaptureAttachments();
  const actions = useQuickCaptureActions();
  const { preferences } = useUserPreferences();
  const canDispatch =
    preferences.layout.showAiShortcuts &&
    !(draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Note && draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily);
  const canExpandToFullDraft =
    draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Note &&
    draft.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Space;
  const disabled = attachments.uploading || attachments.importingPdf;
  const emptyTask =
    draft.intent === CORE_QUICK_CAPTURE_INTENTS.byKey.Task &&
    !draft.title.trim() &&
    !draft.text.trim() &&
    attachments.items.length === 0;
  const submitDisabled = disabled || emptyTask;

  return (
    <div className="flex shrink-0 items-stretch" data-testid="quick-capture-split-button">
      <Button
        className="rounded-r-none px-3 transition-colors duration-[var(--duration-quick)]"
        data-created={draft.createdFeedback ? "true" : undefined}
        disabled={submitDisabled}
        loading={draft.submitPending}
        size="sm"
        type="submit"
      >
        {draft.createdFeedback ? (
          <span>{t("composer.createdCheckmark")}</span>
        ) : (
          <ComposerSubmitLabel destination={draft.destination} intent={draft.intent} />
        )}
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("composer.moreActions")}
              className="rounded-l-none border-l border-primary-foreground/20 px-1.5"
              disabled={submitDisabled}
              size="sm"
              title={t("composer.moreActions")}
              type="button"
            />
          }
        >
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuItem disabled={emptyTask} onClick={() => void actions.handleCreateIntent("create")}>
            <ComposerSubmitLabel destination={draft.destination} intent={draft.intent} />
            <MenuShortcut><Kbd>{formatShortcut("Mod+Enter")}</Kbd></MenuShortcut>
          </MenuItem>
          <MenuSeparator />
          <MenuItem disabled={emptyTask} onClick={() => void actions.handleCreateIntent("open")}>
            <ArrowUpRightIcon />
            <span>{t("composer.createAndOpen")}</span>
          </MenuItem>
          {canDispatch ? (
            <MenuItem disabled={emptyTask} onClick={() => void actions.handleCreateIntent("dispatch")}>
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
