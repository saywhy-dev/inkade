"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  GlideHighlight,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  NodeViewWrapper,
  useReactNodeView,
  type ReactNodeViewProps,
} from "@tiptap/react";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  MaximizeIcon,
  SearchIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useCopyFeedback } from "../../core/editor-formatters.ts";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";
import {
  exportMermaidSvg,
  MermaidZoomDialog,
  useMermaidDiagramSvg,
  useMermaidSvgAutoFit,
} from "../../core/MermaidZoomView.tsx";
import { SHIKI_SUPPORTED_LANGUAGES } from "../../core/shiki-highlighter.ts";
import { useViewportDeferred } from "../../core/viewport-deferred.ts";

type MermaidViewMode = "preview" | "split" | "source";

const MERMAID_VIEW_MODES: ReadonlyArray<{
  readonly mode: MermaidViewMode;
  readonly labelKey:
    | "editor.codeMermaidPreview"
    | "editor.codeMermaidSplit"
    | "editor.codeMermaidSource";
}> = [
  { mode: "preview", labelKey: "editor.codeMermaidPreview" },
  { mode: "split", labelKey: "editor.codeMermaidSplit" },
  { mode: "source", labelKey: "editor.codeMermaidSource" },
];

/**
 * TipTap's `NodeViewContent` ref reads `document.getSelection()` to restore the caret whenever it
 * moves the `contentDOM` into the wrapper. On a document with dozens of code blocks that read forces
 * a style/layout flush per block (~1.5s total on a 48-block document). Off-screen blocks have no
 * caret to preserve, so we attach the same contentDOM with the selection read temporarily disabled.
 */
function DeferredCodeBlockContent({
  active,
  className,
}: {
  readonly active: boolean;
  readonly className?: string | undefined;
}): React.ReactElement {
  const { nodeViewContentRef, nodeViewContentChildren } = useReactNodeView();
  const ref = useCallback(
    (element: HTMLElement | null) => {
      if (active || !element || !nodeViewContentRef) {
        nodeViewContentRef?.(element);
        return;
      }
      const ownerDocument = element.ownerDocument;
      const originalGetSelection = ownerDocument.getSelection.bind(ownerDocument);
      ownerDocument.getSelection = () => null;
      try {
        nodeViewContentRef(element);
      } finally {
        ownerDocument.getSelection = originalGetSelection;
      }
    },
    [active, nodeViewContentRef],
  );
  return (
    <code className={className} data-node-view-content="" ref={ref} style={{ whiteSpace: "pre-wrap" }}>
      {nodeViewContentChildren}
    </code>
  );
}

function isMobileEditorCanvas(): boolean {
  return (
    typeof document !== "undefined" && document.documentElement.dataset.mobileEditor === "true"
  );
}

export function CodeBlockNodeView({
  node,
  updateAttributes,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { readOnly, theme } = useEditorSurface();
  const rawLang = String(node.attrs?.language ?? "plaintext").toLowerCase() || "plaintext";
  const isMermaid = rawLang === "mermaid";
  const codeText = node.textContent;

  const { copied, copyText } = useCopyFeedback(1500);
  const [langOpen, setLangOpen] = useState(false);
  const [langQuery, setLangQuery] = useState("");
  const [mermaidMode, setMermaidMode] = useState<MermaidViewMode>(() => {
    if (!readOnly && rawLang === "mermaid" && node.textContent.trim() === "") {
      return isMobileEditorCanvas() ? "source" : "split";
    }
    return "preview";
  });
  const [zoomOpen, setZoomOpen] = useState(false);
  const mermaidPreviewRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  // Heavy Mermaid diagrams stay as their source text until the card is near the viewport.
  const nearViewport = useViewportDeferred(cardRef, { rootMargin: "500px 0px" });

  const filteredLanguages = useMemo(() => {
    const q = langQuery.trim().toLowerCase();
    if (!q) return SHIKI_SUPPORTED_LANGUAGES;
    return SHIKI_SUPPORTED_LANGUAGES.filter((l) => l.includes(q));
  }, [langQuery]);

  const { safeSvg: safeMermaidSvg, error: mermaidError } = useMermaidDiagramSvg({
    chart: codeText,
    theme,
    enabled: isMermaid && nearViewport,
    debounceMs: 180,
    idPrefix: "inkade-ed-mermaid",
    errorFallback: t("reader.mermaidRenderFailed"),
  });

  const displayLangLabel =
    rawLang === "plaintext" || rawLang === "text" ? t("editor.codeLanguagePlain") : rawLang;

  const showSourceEditor = !isMermaid || mermaidMode === "source" || mermaidMode === "split";
  const showMermaidPreview = isMermaid && (mermaidMode === "preview" || mermaidMode === "split");
  useMermaidSvgAutoFit(mermaidPreviewRef, safeMermaidSvg, showMermaidPreview);

  // First paint for off-screen blocks: plain text + a static language chip. The interactive header
  // (popover, toolbars, copy/zoom buttons, Mermaid preview) mounts only when the card is near the
  // viewport, so a 48-code-block document does not commit ~100 Base UI widgets on first paint.
  if (!nearViewport) {
    return (
      <NodeViewWrapper
        className="inkade-block-code my-4 overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-code text-code-foreground"
        data-code-deferred="true"
        data-language={rawLang}
        data-slot="code-block-card"
        data-type="inkade-code-block"
        ref={cardRef}
      >
        <div
          className="not-typeset border-b border-[var(--inkade-divider)] bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
          contentEditable={false}
          data-code-header="true"
        >
          <span className="font-mono text-[11px] font-medium text-foreground/80">
            {displayLangLabel}
          </span>
        </div>
        <pre className="!m-0 !rounded-none !border-0 !bg-transparent overflow-x-auto whitespace-pre p-3.5 font-mono text-[13px] leading-relaxed">
          <DeferredCodeBlockContent active={false} className={`language-${rawLang}`} />
        </pre>
      </NodeViewWrapper>
    );
  }

  return (
    <>
      <NodeViewWrapper
        ref={cardRef}
        className="inkade-block-code my-4 overflow-hidden rounded-[var(--radius-panel)] border border-border/80 bg-code text-code-foreground"
        data-language={rawLang}
        data-mermaid-card={isMermaid ? "editor" : undefined}
        data-slot="code-block-card"
        data-type="inkade-code-block"
      >
        {/* Header Bar */}
        <div
          className="not-typeset flex flex-wrap items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
          contentEditable={false}
          data-code-header="true"
          data-mermaid-header={isMermaid ? "true" : undefined}
        >
          <div className="flex items-center gap-2">
            {readOnly ? (
              <span className="font-mono text-[11px] font-medium text-foreground/80">
                {displayLangLabel}
              </span>
            ) : (
              <Popover
                onOpenChange={(next) => {
                  setLangOpen(next);
                  if (!next) setLangQuery("");
                }}
                open={langOpen}
              >
                <PopoverTrigger
                  render={
                    <button
                      aria-label={`${t("editor.codeLanguagePlaceholder")}: ${displayLangLabel}`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 -ml-1.5 font-mono text-[11px] font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
                      type="button"
                    />
                  }
                >
                  <span>{displayLangLabel}</span>
                  <ChevronDownIcon className="size-3 opacity-70" />
                </PopoverTrigger>
                <PopoverPopup align="start" className="w-52" viewportClassName="gap-1.5 p-2">
                  <Input
                    autoFocus
                    onChange={(e) => setLangQuery(e.target.value)}
                    placeholder={t("editor.codeLanguagePlaceholder")}
                    size="xs"
                    startAddon={<SearchIcon className="size-3" />}
                    value={langQuery}
                  />
                  <div className="max-h-48 overflow-y-auto [scrollbar-gutter:stable]">
                    {filteredLanguages.length === 0 ? (
                      <div className="px-2 py-2.5 text-center text-xs text-muted-foreground">
                        {t("editor.codeLanguageEmpty")}
                      </div>
                    ) : (
                      <GlideHighlight
                        className="flex flex-col gap-0.5"
                        highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
                        mode="pointer"
                      >
                        {filteredLanguages.map((lang) => (
                          <button
                            className={cn(
                              "relative z-10 flex w-full cursor-pointer items-center justify-between rounded-[var(--radius-menu-item)] px-2 py-1 text-left font-mono text-xs transition-colors hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                              lang === rawLang
                                ? "bg-accent/70 text-foreground"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                            data-glide-item
                            key={lang}
                            onClick={() => {
                              updateAttributes({ language: lang });
                              if (lang === "mermaid" && !readOnly && codeText.trim() === "") {
                                setMermaidMode(isMobileEditorCanvas() ? "source" : "split");
                              }
                              setLangOpen(false);
                              setLangQuery("");
                            }}
                            type="button"
                          >
                            <span>{lang === "plaintext" ? t("editor.codeLanguagePlain") : lang}</span>
                            {lang === rawLang && <CheckIcon className="size-3 text-primary" />}
                          </button>
                        ))}
                      </GlideHighlight>
                    )}
                  </div>
                </PopoverPopup>
              </Popover>
            )}

            {isMermaid && (
              <SegmentedControl size="sm">
                {MERMAID_VIEW_MODES.map(({ mode, labelKey }) => (
                  <SegmentedControlItem
                    data-mermaid-mode={mode}
                    key={mode}
                    onClick={() => setMermaidMode(mode)}
                    pressed={mermaidMode === mode}
                  >
                    {t(labelKey)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            )}
          </div>

          <div className="flex items-center gap-1">
            {isMermaid && safeMermaidSvg && (
              <>
                <Button
                  data-mermaid-export="true"
                  onClick={() => exportMermaidSvg(safeMermaidSvg)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <DownloadIcon className="size-3.5" />
                  {t("reader.exportSvg")}
                </Button>
                <Button
                  aria-label={t("reader.zoomDiagram")}
                  data-mermaid-zoom="true"
                  onClick={() => setZoomOpen(true)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <MaximizeIcon className="size-3.5" />
                </Button>
              </>
            )}
            <Button onClick={() => void copyText(codeText)} size="xs" type="button" variant="ghost">
              {copied ? <CheckIcon className="size-3.5 text-success-text" /> : <CopyIcon className="size-3.5" />}
              {copied ? t("common.copied") : t("common.copy")}
            </Button>
          </div>
        </div>

        {/* Body: Code Editor + optional Live Mermaid Preview */}
        <div
          className={cn(
            isMermaid && mermaidMode === "split" && "grid grid-cols-1 divide-y md:grid-cols-2 md:divide-x md:divide-y-0",
          )}
        >
          {showMermaidPreview && (
            <div
              className={cn(
                "not-typeset flex min-h-[220px] flex-col items-center justify-center bg-card/70 p-4",
                !readOnly && mermaidMode === "preview" && "cursor-pointer",
              )}
              contentEditable={false}
              onDoubleClick={() => {
                if (!readOnly && mermaidMode === "preview") {
                  setMermaidMode(isMobileEditorCanvas() ? "source" : "split");
                }
              }}
            >
              {safeMermaidSvg ? (
                <div
                  className="w-full overflow-x-auto pb-1 [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:max-h-[420px] [&_svg]:max-w-full"
                  dangerouslySetInnerHTML={{ __html: safeMermaidSvg }}
                  ref={mermaidPreviewRef}
                />
              ) : mermaidError ? (
                <div className="flex flex-col items-center gap-1.5 text-center text-xs text-destructive-text">
                  <span>{mermaidError}</span>
                  {!readOnly && mermaidMode === "preview" && (
                    <Button
                      onClick={() => setMermaidMode("source")}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {t("editor.codeMermaidSource")}
                    </Button>
                  )}
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t("editor.codeMermaidPlaceholder")}
                </span>
              )}
            </div>
          )}

          <pre
            className={cn(
              "!m-0 !rounded-none !border-0 !bg-transparent overflow-x-auto whitespace-pre p-3.5 font-mono text-[13px] leading-relaxed",
              !showSourceEditor && "hidden",
            )}
          >
            <DeferredCodeBlockContent active className={`language-${rawLang}`} />
          </pre>
        </div>
      </NodeViewWrapper>

      {isMermaid && safeMermaidSvg && (
        <MermaidZoomDialog
          allowPngExport={false}
          onOpenChange={setZoomOpen}
          open={zoomOpen}
          safeSvg={safeMermaidSvg}
          theme={theme}
        />
      )}
    </>
  );
}
