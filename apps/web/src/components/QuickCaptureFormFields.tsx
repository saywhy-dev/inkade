import { asSpaceId, type SpaceId } from "@inkade/core";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { aggregateTagCounts } from "./shell/workspace-documents.ts";
import { VoiceCaptureBar } from "./VoiceCaptureBar.tsx";
import { QuickCaptureChipBar } from "./quick-capture/composer-chip-bar.tsx";
import { QuickCaptureBodyField, QuickCaptureTitleField } from "./quick-capture/quick-capture-primary-fields.tsx";
import { QuickCaptureOptionalFields } from "./quick-capture/quick-capture-optional-fields.tsx";
import { QuickCaptureUrlBanner } from "./quick-capture/quick-capture-url-banner.tsx";
import type { QuickCaptureIngest } from "./useQuickCaptureIngest.ts";

/**
 * Progressive-disclosure body of the unified creation composer: a title (note/task only), the
 * borderless rich canvas, one chip row for every inline affordance, and collapsible URL/tag rows.
 */
export function QuickCaptureFormFields({
  ingest,
  onNavigateDoc,
}: {
  readonly ingest: QuickCaptureIngest;
  readonly onNavigateDoc: (docId: string) => void;
}): React.ReactElement {
  const [voiceOpen, setVoiceOpen] = useState(false);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const urlFieldVisible = ingest.showUrlField || Boolean(ingest.watchedSourceUrl.trim());
  const tagsFieldVisible = ingest.showTagsField || Boolean(ingest.watchedTagsText.trim());
  const selectedSpaceId = (ingest.watchedSpaceId || ingest.defaultWritableSpaceId) as SpaceId;
  const voiceTargetSpaceId =
    (ingest.watchedMode === "note" || ingest.watchedMode === "task") && ingest.watchedSpaceId
      ? asSpaceId(ingest.watchedSpaceId)
      : ingest.defaultInboxSpaceId;
  const showTitle = ingest.watchedMode === "note" || ingest.watchedMode === "task";
  const tagOptions = useMemo(
    () => aggregateTagCounts(ingest.composerDocs).slice(0, 24).map((item) => item.tag),
    [ingest.composerDocs],
  );

  return (
    <>
      {showTitle ? <QuickCaptureTitleField ingest={ingest} /> : null}

      <QuickCaptureBodyField ingest={ingest} showTitle={showTitle} />

      <input
        accept="image/*"
        className="hidden"
        data-testid="quick-capture-attach-input"
        multiple
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length > 0) void ingest.uploadAttachmentFiles(files);
        }}
        ref={attachInputRef}
        type="file"
      />

      <QuickCaptureChipBar
        attachInputRef={attachInputRef}
        ingest={ingest}
        onToggleVoice={() => setVoiceOpen((prev) => !prev)}
        selectedSpaceId={selectedSpaceId}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
        voiceOpen={voiceOpen}
      />

      {voiceOpen ? (
        <VoiceCaptureBar
          onClose={() => setVoiceOpen(false)}
          onTranscribed={(res) => {
            if (res.document && ingest.watchedMode !== "daily") onNavigateDoc(res.document.id);
            else if (res.text) {
              const prev = ingest.form.getValues("text");
              ingest.form.setValue("text", prev ? `${prev}\n\n${res.text}` : res.text, { shouldDirty: true });
            }
          }}
          spaceId={voiceTargetSpaceId}
          target={ingest.watchedMode === "daily" ? "daily" : "clip"}
          userNotesMarkdown={ingest.watchedText}
        />
      ) : null}

      <QuickCaptureOptionalFields
        ingest={ingest}
        tagOptions={tagOptions}
        tagsFieldVisible={tagsFieldVisible}
        urlFieldVisible={urlFieldVisible}
      />
      <QuickCaptureUrlBanner ingest={ingest} onNavigateDoc={onNavigateDoc} />
    </>
  );
}
