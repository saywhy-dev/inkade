import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { ChatIcon, SendIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export function DocumentStatusFooter({
  doc,
  readingStats,
  revisionCount,
  sepia,
  onOpenRevisions,
  contextualBadge,
}: {
  readonly doc: DocumentRecord;
  readonly readingStats: DocumentDetailState["stage"]["readingStats"];
  readonly revisionCount: number;
  readonly sepia: boolean;
  readonly onOpenRevisions: () => void;
  readonly contextualBadge?: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  return (
    <footer
      className={cn(
        "flex shrink-0 flex-nowrap items-center justify-between gap-2 border-t border-[var(--inkade-divider)] bg-background px-4 py-1.5 text-[11px] text-foreground/75 lg:px-8",
        sepia && "inkade-paper-sepia",
      )}
      data-testid="document-status-bar"
    >
      <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap tabular-nums">
        {supportsDirectMarkdown && (
          <>
            <span className="truncate">
              {t("document.statusWordCharCount", { words: readingStats.wordCount, chars: readingStats.charCount })}
            </span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline">{t("reader.readingTime", { minutes: readingStats.minutes })}</span>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 [--inkade-touch-expand-block-pad:2px] [--inkade-touch-expand-inline-pad:2px]">
        {contextualBadge}
        <button
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono transition-colors hover:bg-accent hover:text-foreground max-md:min-h-6 pointer-coarse:min-h-6"
          data-touch-expand="true"
          onClick={onOpenRevisions}
          title={t("document.statusRevisionsCount", { count: revisionCount })}
          type="button"
        >
          <span>{t("common.version", { version: doc.version })}</span>
        </button>
      </div>
    </footer>
  );
}

export function DocumentContextualAiButton({ onDispatch }: { readonly onDispatch: () => void }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="pointer-events-auto absolute right-5 bottom-4 z-10 hidden lg:block">
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("document.contextualAiAria")}
              className="rounded-full border border-border/60 bg-background/90 text-muted-foreground shadow-xs backdrop-blur-xs hover:text-foreground"
              data-testid="document-contextual-ai-btn"
              size="icon-sm"
              title={t("document.contextualAiAria")}
              variant="ghost"
            />
          }
        >
          <SparklesIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuItem onClick={() => useWorkspaceShellStore.getState().toggleRightRail("ask")}>
            <ChatIcon /><span>{t("document.contextualAskAction")}</span>
          </MenuItem>
          <MenuItem onClick={onDispatch}><SendIcon /><span>{t("document.contextualDispatchAction")}</span></MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
