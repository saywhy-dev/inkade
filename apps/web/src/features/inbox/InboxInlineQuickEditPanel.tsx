import type { DocumentRecord, DocumentSummary, Space } from "@inkade/core";
import { RichMarkdownComposer, type RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Textarea } from "@inkade/ui";
import type React from "react";
import { useRef, useState } from "react";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

export function InboxInlineQuickEditPanel({
  fullDoc,
  spaces,
  allDocs,
  pending,
  onSave,
  onCancel,
}: {
  readonly fullDoc: DocumentRecord;
  readonly spaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly pending: boolean;
  readonly onSave: (patch: { readonly title: string; readonly contentMarkdown: string }) => void;
  readonly onCancel: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [titleDraft, setTitleDraft] = useState(fullDoc.title);
  const [bodyDraft, setBodyDraft] = useState(fullDoc.contentMarkdown);
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
      data-testid="inbox-inline-quick-edit"
    >
      <Textarea
        aria-label={t("inbox.quickEditTitlePlaceholder")}
        className="min-h-0 resize-none border-0 bg-transparent px-0 py-0 text-base font-semibold leading-snug shadow-none [field-sizing:content] focus-visible:ring-0"
        onChange={(e) => setTitleDraft(e.target.value.replace(/\r?\n/g, " "))}
        onKeyDown={(e) => {
          if (isImeReactKeyEvent(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            composerRef.current?.focus();
          }
        }}
        placeholder={t("inbox.quickEditTitlePlaceholder")}
        rows={1}
        value={titleDraft}
      />
      <div className="border-t border-[var(--inkade-divider)] pt-2">
        <RichMarkdownComposer
          ariaLabel={t("inbox.quickEdit")}
          minRows={6}
          onCancel={onCancel}
          onChange={setBodyDraft}
          onSubmit={() => {
            const latestBody = composerRef.current?.flushMarkdown() ?? bodyDraft;
            onSave({ title: titleDraft.trim(), contentMarkdown: latestBody });
          }}
          preset="composer"
          ref={composerRef}
          spaces={spaces}
          testId="inbox-inline-quick-edit-composer"
          value={bodyDraft}
          variant="borderless"
          workspaceDocs={allDocs}
        />
      </div>
      <div className="flex items-center justify-end gap-1.5 border-t border-[var(--inkade-divider)] pt-2.5">
        <Button onClick={onCancel} size="xs" type="button" variant="ghost">
          {t("common.cancel")}
        </Button>
        <Button
          disabled={pending}
          loading={pending}
          onClick={() => {
            const latestBody = composerRef.current?.flushMarkdown() ?? bodyDraft;
            onSave({ title: titleDraft.trim(), contentMarkdown: latestBody });
          }}
          size="xs"
          type="button"
          variant="default"
        >
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}
