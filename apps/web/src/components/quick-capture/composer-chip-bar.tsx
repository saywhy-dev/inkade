import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "@inkade/ui";
import {
  CheckIcon,
  CheckSquareIcon,
  HashtagIcon,
  Link2Icon,
  MicrophoneAltIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import {
  ComposerChip,
  DocKindChip,
  PriorityChip,
  ScheduleChip,
  SpaceChip,
  TemplateChip,
} from "./composer-chips.tsx";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";

export interface QuickCaptureChipBarProps {
  readonly ingest: QuickCaptureIngest;
  readonly selectedSpaceId: SpaceId;
  readonly tagsFieldVisible: boolean;
  readonly urlFieldVisible: boolean;
  readonly voiceOpen: boolean;
  readonly attachInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onToggleVoice: () => void;
}

export function QuickCaptureChipBar({
  ingest,
  selectedSpaceId,
  tagsFieldVisible,
  urlFieldVisible,
  voiceOpen,
  attachInputRef,
  onToggleVoice,
}: QuickCaptureChipBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isTaskMode = ingest.watchedMode === "task";
  const isNoteMode = ingest.watchedMode === "note";

  return (
    <div className="flex flex-wrap items-center gap-1">
      {ingest.watchedMode === "note" || ingest.watchedMode === "task" ? (
        <SpaceChip ingest={ingest} selectedSpaceId={selectedSpaceId} />
      ) : null}
      {isTaskMode ? (
        <>
          <ScheduleChip ingest={ingest} />
          <PriorityChip ingest={ingest} />
        </>
      ) : null}
      {isNoteMode ? (
        <>
          <DocKindChip ingest={ingest} />
          {ingest.composerTemplates.length > 0 ? <TemplateChip ingest={ingest} /> : null}
        </>
      ) : null}
      {ingest.watchedMode === "daily" ? (
        <ComposerChip
          active={ingest.watchedCaptureAsTodo || ingest.watchedMarkForAde}
          ariaPressed={ingest.watchedCaptureAsTodo}
          icon={<CheckSquareIcon />}
          label={t("dialogs.captureAsTodoLabel")}
          onClick={() => ingest.form.setValue("captureAsTodo", !ingest.watchedCaptureAsTodo, { shouldDirty: true })}
        />
      ) : null}
      <ComposerChip
        active={tagsFieldVisible}
        ariaPressed={tagsFieldVisible}
        icon={<HashtagIcon />}
        label={t("dialogs.addTagsToggle")}
        onClick={() => ingest.setShowTagsField((prev) => !prev)}
      />
      <ComposerChip
        active={urlFieldVisible}
        ariaPressed={urlFieldVisible}
        icon={<Link2Icon />}
        label={t("dialogs.addLinkToggle")}
        onClick={() => ingest.setShowUrlField((prev) => !prev)}
      />
      <div className="ml-0.5 flex items-center gap-0.5">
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
                variant={ingest.watchedMarkForAde ? "secondary" : "ghost"}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuItem
              data-testid="quick-capture-attach-btn"
              onClick={() => attachInputRef.current?.click()}
            >
              <PaperclipIcon />
              <span>{t("composer.attachFiles")}</span>
            </MenuItem>
            <MenuItem
              aria-checked={ingest.watchedMarkForAde}
              onClick={() =>
                ingest.form.setValue("markForAde", !ingest.watchedMarkForAde, { shouldDirty: true })
              }
            >
              <SparklesIcon />
              <span className="flex-1">{t("composer.adeChip")}</span>
              {ingest.watchedMarkForAde ? <CheckIcon className="size-3.5 text-primary" /> : null}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}
