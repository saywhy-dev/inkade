import type { AudioTranscribeResult, DocumentTemplate, SpaceId, TemplateId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Input,
  ListTreeIcon,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CodeFileIcon } from "@solar-icons/react/linear/code-file";
import { DocumentTextIcon } from "@solar-icons/react/linear/document-text";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { Microphone3Icon } from "@solar-icons/react/linear/microphone-3";
import { PaperclipIcon } from "@solar-icons/react/linear/paperclip";
import type React from "react";
import { useRef, useState } from "react";
import { VoiceCaptureBar } from "../../components/VoiceCaptureBar.tsx";

export interface NewDocStarterStripProps {
  readonly activeKind: "article" | "outline";
  readonly templates: readonly DocumentTemplate[];
  readonly busy: boolean;
  readonly initialStarterAction?: "clip" | "import" | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly userNotesMarkdown?: string | undefined;
  readonly onSelectBlankArticle: () => void;
  readonly onSelectOutline: () => void;
  readonly onApplyTemplate: (templateId: TemplateId) => void;
  readonly onClipUrl: (url: string) => void;
  readonly onImportFile: (file: File) => void;
  readonly onVoiceTranscribed?: ((result: AudioTranscribeResult) => void) | undefined;
}

type StarterInputPanel = "none" | "clip" | "voice";

function StarterPillButton({
  active = false,
  expanded,
  testId,
  disabled,
  onClick,
  icon,
  label,
}: {
  readonly active?: boolean;
  readonly expanded?: boolean | undefined;
  readonly testId: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly icon: React.ReactElement;
  readonly label: string;
}): React.ReactElement {
  return (
    <Button
      {...(expanded !== undefined ? { "aria-expanded": expanded } : { "aria-pressed": active })}
      className={cn(
        "h-7 gap-1.5 rounded-full px-2.5 text-xs",
        active && "border-primary/40 bg-accent/60 text-foreground",
      )}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      size="xs"
      type="button"
      variant="outline"
    >
      {icon}
      <span>{label}</span>
    </Button>
  );
}

export function NewDocStarterStrip({
  activeKind,
  templates,
  busy,
  initialStarterAction,
  spaceId,
  userNotesMarkdown,
  onSelectBlankArticle,
  onSelectOutline,
  onApplyTemplate,
  onClipUrl,
  onImportFile,
  onVoiceTranscribed,
}: NewDocStarterStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeInputPanel, setActiveInputPanel] = useState<StarterInputPanel>(
    initialStarterAction === "clip" ? "clip" : "none",
  );
  const [clipUrl, setClipUrl] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const togglePanel = (panel: "clip" | "voice"): void => {
    setActiveInputPanel((prev) => (prev === panel ? "none" : panel));
  };

  const submitClip = (event: React.FormEvent): void => {
    event.preventDefault();
    const cleaned = clipUrl.trim();
    if (!cleaned || busy) return;
    onClipUrl(cleaned);
  };

  return (
    <div className="flex flex-col gap-2 py-0.5" data-testid="new-doc-starter-strip">
      <input
        accept=".md,.markdown,.docx,.pdf,application/pdf"
        className="hidden"
        data-testid="new-doc-import-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onImportFile(file);
        }}
        ref={fileInputRef}
        type="file"
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <StarterPillButton
          active={activeKind === "article"}
          disabled={busy}
          icon={<DocumentTextIcon className="size-3.5 text-muted-foreground" />}
          label={t("document.starterBlankArticle")}
          onClick={onSelectBlankArticle}
          testId="starter-blank-article"
        />
        <StarterPillButton
          active={activeKind === "outline"}
          disabled={busy}
          icon={<ListTreeIcon className="size-3.5 text-muted-foreground" />}
          label={t("document.starterOutlineDoc")}
          onClick={onSelectOutline}
          testId="starter-outline-doc"
        />
        <Menu>
          <MenuTrigger
            render={
              <Button className="h-7 gap-1.5 rounded-full px-2.5 text-xs" data-testid="starter-from-template" disabled={busy} size="xs" type="button" variant="outline" />
            }
          >
            <CodeFileIcon className="size-3.5 text-muted-foreground" />
            <span>{t("document.starterFromTemplate")}</span>
          </MenuTrigger>
          <MenuPopup align="start">
            {templates.length === 0 ? (
              <MenuItem disabled><span className="text-xs text-muted-foreground">{t("document.starterTemplatesEmpty")}</span></MenuItem>
            ) : (
              templates.map((tpl) => (
                <MenuItem key={tpl.id} onClick={() => onApplyTemplate(tpl.id)}>
                  <span className="truncate">{tpl.name}</span>
                </MenuItem>
              ))
            )}
          </MenuPopup>
        </Menu>
        <StarterPillButton
          active={activeInputPanel === "clip"}
          disabled={busy}
          expanded={activeInputPanel === "clip"}
          icon={<LinkMinimalistic2Icon className="size-3.5 text-muted-foreground" />}
          label={t("document.starterPasteClip")}
          onClick={() => togglePanel("clip")}
          testId="starter-paste-clip"
        />
        <StarterPillButton
          active={initialStarterAction === "import"}
          disabled={busy}
          icon={<PaperclipIcon className="size-3.5 text-muted-foreground" />}
          label={t("document.starterImportFile")}
          onClick={() => fileInputRef.current?.click()}
          testId="starter-import-file"
        />
        <StarterPillButton
          active={activeInputPanel === "voice"}
          disabled={busy}
          expanded={activeInputPanel === "voice"}
          icon={<Microphone3Icon className="size-3.5 text-muted-foreground" />}
          label={t("document.starterVoiceCapture")}
          onClick={() => togglePanel("voice")}
          testId="starter-voice-capture"
        />
      </div>

      {activeInputPanel === "voice" && (
        <VoiceCaptureBar
          className="max-w-2xl"
          onClose={() => setActiveInputPanel("none")}
          onTranscribed={(result) => {
            setActiveInputPanel("none");
            onVoiceTranscribed?.(result);
          }}
          spaceId={spaceId}
          target="clip"
          userNotesMarkdown={userNotesMarkdown}
        />
      )}

      {activeInputPanel === "clip" && (
        <form className="flex max-w-xl items-center gap-1.5 rounded-lg border border-border/75 bg-muted/25 p-1.5" onSubmit={submitClip}>
          <Input
            autoFocus
            className="h-7 flex-1 border-0 bg-transparent text-xs shadow-none focus-visible:ring-0"
            data-testid="starter-clip-url-input"
            disabled={busy}
            onChange={(e) => setClipUrl(e.target.value)}
            placeholder={t("document.starterClipPlaceholder")}
            size="sm"
            type="url"
            value={clipUrl}
          />
          <Button disabled={busy || clipUrl.trim().length === 0} loading={busy} size="xs" type="submit">
            {t("document.starterClipSubmit")}
          </Button>
          <Button aria-label={t("common.close")} onClick={() => setActiveInputPanel("none")} size="icon-xs" title={t("common.close")} type="button" variant="ghost">
            <CloseIcon className="size-3.5" />
          </Button>
        </form>
      )}
    </div>
  );
}
