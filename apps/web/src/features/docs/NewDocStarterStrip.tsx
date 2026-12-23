import type { AudioTranscribeResult, DocumentTemplate, SpaceId, TemplateId, EditableDocumentKind } from "@inkade/core";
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
import {
  CloseIcon,
  CodeFileIcon,
  Link2Icon,
  MicrophoneAltIcon,
  PaperclipIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { VoiceCaptureBar } from "../../components/VoiceCaptureBar.tsx";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import { AUDIO_TRANSCRIBE_TARGETS, DOCUMENT_KINDS } from "@inkade/core";

export interface NewDocStarterStripProps {
  readonly activeKind: EditableDocumentKind;
  readonly templates: readonly DocumentTemplate[];
  readonly busy: boolean;
  readonly initialStarterAction?: "clip" | "import" | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly userNotesMarkdown?: string | undefined;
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
      className={cn("h-7 gap-1.5 rounded-full px-2.5 text-xs", active && "border-primary/40 bg-accent/60 text-foreground")}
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

function StarterTemplateMenu({
  templates,
  busy,
  onApplyTemplate,
}: {
  readonly templates: readonly DocumentTemplate[];
  readonly busy: boolean;
  readonly onApplyTemplate: (templateId: TemplateId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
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
  );
}

function StarterClipUrlForm({
  clipUrl,
  busy,
  onChangeUrl,
  onSubmit,
  onClose,
}: {
  readonly clipUrl: string;
  readonly busy: boolean;
  readonly onChangeUrl: (val: string) => void;
  readonly onSubmit: (event: React.FormEvent) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <form
      className="flex max-w-xl items-center gap-1.5 rounded-lg border border-border/75 bg-muted/25 p-1.5"
      onKeyDown={(e) => {
        if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
      }}
      onSubmit={onSubmit}
    >
      <Input
        autoFocus
        className="h-7 flex-1 border-0 bg-transparent text-xs shadow-none focus-visible:ring-0"
        data-testid="starter-clip-url-input"
        disabled={busy}
        onChange={(e) => onChangeUrl(e.target.value)}
        placeholder={t("document.starterClipPlaceholder")}
        size="sm"
        type="url"
        value={clipUrl}
      />
      <Button disabled={busy || clipUrl.trim().length === 0} loading={busy} size="xs" type="submit">{t("document.starterClipSubmit")}</Button>
      <Button aria-label={t("common.close")} onClick={onClose} size="icon-xs" title={t("common.close")} type="button" variant="ghost">
        <CloseIcon />
      </Button>
    </form>
  );
}

function StarterImportClipMenu({
  active,
  busy,
  onOpenClip,
  onTriggerImport,
}: {
  readonly active: boolean;
  readonly busy: boolean;
  readonly onOpenClip: () => void;
  readonly onTriggerImport: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            className={cn("h-7 gap-1.5 rounded-full px-2.5 text-xs", active && "border-primary/40 bg-accent/60 text-foreground")}
            data-testid="starter-import-clip"
            disabled={busy}
            size="xs"
            type="button"
            variant="outline"
          />
        }
      >
        <PaperclipIcon className="size-3.5 text-muted-foreground" />
        <span>{t("document.starterImportOrClip")}</span>
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuItem data-testid="starter-paste-clip" onClick={onOpenClip}>
          <Link2Icon className="size-3.5 text-muted-foreground" />
          <span>{t("document.starterPasteClip")}</span>
        </MenuItem>
        <MenuItem data-testid="starter-import-file" onClick={onTriggerImport}>
          <PaperclipIcon className="size-3.5 text-muted-foreground" />
          <span>{t("document.starterImportFile")}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function NewDocStarterStrip({
  activeKind,
  templates,
  busy,
  initialStarterAction,
  spaceId,
  userNotesMarkdown,
  onSelectOutline,
  onApplyTemplate,
  onClipUrl,
  onImportFile,
  onVoiceTranscribed,
}: NewDocStarterStripProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeInputPanel, setActiveInputPanel] = useState<StarterInputPanel>(initialStarterAction === "clip" ? "clip" : "none");
  const [clipUrl, setClipUrl] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const togglePanel = (panel: "clip" | "voice"): void => setActiveInputPanel((prev) => (prev === panel ? "none" : panel));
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
        <StarterPillButton active={activeKind === DOCUMENT_KINDS.byKey.Outline} disabled={busy} icon={<ListTreeIcon className="size-3.5 text-muted-foreground" />} label={t("document.starterOutlineDoc")} onClick={onSelectOutline} testId="starter-outline-doc" />
        <StarterTemplateMenu busy={busy} onApplyTemplate={onApplyTemplate} templates={templates} />
        <StarterImportClipMenu active={activeInputPanel === "clip" || initialStarterAction === "import"} busy={busy} onOpenClip={() => togglePanel("clip")} onTriggerImport={() => fileInputRef.current?.click()} />
        <StarterPillButton active={activeInputPanel === "voice"} disabled={busy} expanded={activeInputPanel === "voice"} icon={<MicrophoneAltIcon className="size-3.5 text-muted-foreground" />} label={t("document.starterVoiceCapture")} onClick={() => togglePanel("voice")} testId="starter-voice-capture" />
      </div>
      {activeInputPanel === "voice" && (
        <VoiceCaptureBar
          className="max-w-2xl"
          onClose={() => setActiveInputPanel("none")}
          onTranscribed={(result) => { setActiveInputPanel("none"); onVoiceTranscribed?.(result); }}
          spaceId={spaceId}
          target={AUDIO_TRANSCRIBE_TARGETS.byKey.Clip}
          userNotesMarkdown={userNotesMarkdown}
        />
      )}
      {activeInputPanel === "clip" && (
        <StarterClipUrlForm busy={busy} clipUrl={clipUrl} onChangeUrl={setClipUrl} onClose={() => setActiveInputPanel("none")} onSubmit={submitClip} />
      )}
    </div>
  );
}
