import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  CheckSquareIcon,
  HashtagIcon,
  Link2Icon,
  MicrophoneAltIcon,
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
      <ComposerChip
        active={voiceOpen}
        ariaPressed={voiceOpen}
        icon={<MicrophoneAltIcon />}
        label={t("voice.quickCaptureVoiceBtn")}
        onClick={onToggleVoice}
        testId="quick-capture-voice-toggle"
      />
      <ComposerChip
        icon={<PaperclipIcon />}
        label={t("composer.attachFiles")}
        onClick={() => attachInputRef.current?.click()}
        testId="quick-capture-attach-btn"
      />
      <ComposerChip
        active={ingest.watchedMarkForAde}
        ariaPressed={ingest.watchedMarkForAde}
        icon={<SparklesIcon />}
        label={t("composer.adeChip")}
        onClick={() => ingest.form.setValue("markForAde", !ingest.watchedMarkForAde, { shouldDirty: true })}
        title={t("dialogs.markForAdeDesc")}
      />
    </div>
  );
}
