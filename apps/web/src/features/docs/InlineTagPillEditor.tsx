import type { WorkspaceTagEntry } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { TagPill } from "@inkade/ui";
import { CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useState } from "react";
import {
  DocumentTagComboPicker,
  normalizeTagLookupKey,
  resolveTagSemanticHue,
  WorkspaceTagRegistryReader,
} from "./DocumentTagComboPicker.tsx";

export interface InlineTagPillEditorProps {
  readonly tags: readonly string[];
  readonly isReadOnly?: boolean | undefined;
  readonly onUpdateTags?: ((nextTags: readonly string[]) => void) | undefined;
  readonly onNavigateTag?: ((tag: string) => void) | undefined;
  readonly variant: "strip" | "inspector";
  readonly listTestId?: string | undefined;
  readonly inputTestId?: string | undefined;
  readonly addButtonTestId?: string | undefined;
  readonly emptyFallback?: React.ReactNode | undefined;
}

const EMPTY_TAG_ENTRIES: readonly WorkspaceTagEntry[] = [];

export function InlineTagPillEditor({
  tags,
  isReadOnly = false,
  onUpdateTags,
  onNavigateTag,
  variant,
  listTestId,
  inputTestId,
  addButtonTestId,
  emptyFallback = null,
}: InlineTagPillEditorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const [stripExpanded, setStripExpanded] = useState(false);
  const [workspaceTags, setWorkspaceTags] = useState<readonly WorkspaceTagEntry[]>(EMPTY_TAG_ENTRIES);
  const handleLoadedTags = useCallback((next: readonly WorkspaceTagEntry[]) => setWorkspaceTags(next), []);

  const isStrip = variant === "strip";
  const canEdit = !isReadOnly && Boolean(onUpdateTags);
  const STRIP_COLLAPSED_TAG_LIMIT = 5;
  const hiddenStripTagCount =
    isStrip && !stripExpanded && tags.length > STRIP_COLLAPSED_TAG_LIMIT
      ? tags.length - STRIP_COLLAPSED_TAG_LIMIT
      : 0;
  const visibleTags = hiddenStripTagCount > 0 ? tags.slice(0, STRIP_COLLAPSED_TAG_LIMIT) : tags;

  return (
    <div
      className={
        isStrip
          ? "flex shrink-0 flex-nowrap items-center gap-1"
          : "flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1"
      }
      data-testid={listTestId}
    >
      {sdkCtx?.client ? <WorkspaceTagRegistryReader onTags={handleLoadedTags} /> : null}
      {visibleTags.map((tag) => {
        const hue = resolveTagSemanticHue(tag, workspaceTags);
        return (
          <span className="group/tag relative inline-flex shrink-0 items-center" key={tag}>
            <TagPill
              color={hue}
              onClick={onNavigateTag ? () => onNavigateTag(tag) : undefined}
              size="sm"
              tag={tag}
            />
            {canEdit && (
              <button
                aria-label={t("document.removeTagAria", { tag })}
                className="relative ml-0.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-100 transition-opacity duration-[var(--duration-quick)] [--inkade-touch-expand-block-pad:10px] [--inkade-touch-expand-inline-pad:10px] hover:bg-muted hover:text-foreground focus-visible:opacity-100 md:-ml-0.5 md:size-4 md:opacity-0 md:group-hover/tag:opacity-100 md:group-focus-within/tag:opacity-100 [@media(pointer:coarse)]:ml-0.5 [@media(pointer:coarse)]:size-6 [@media(pointer:coarse)]:opacity-100"
                data-touch-expand="true"
                onClick={() =>
                  onUpdateTags?.(tags.filter((item) => normalizeTagLookupKey(item) !== normalizeTagLookupKey(tag)))
                }
                type="button"
              >
                <CloseIcon className="size-3 md:size-2.5 [@media(pointer:coarse)]:size-3" />
              </button>
            )}
          </span>
        );
      })}
      {hiddenStripTagCount > 0 ? (
        <button
          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full bg-muted/65 px-2 font-mono text-[11px] font-medium tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={() => setStripExpanded(true)}
          type="button"
        >
          +{hiddenStripTagCount}
        </button>
      ) : null}
      {canEdit && (
        <DocumentTagComboPicker
          addButtonTestId={addButtonTestId}
          existingTags={tags}
          inputTestId={inputTestId}
          isStrip={isStrip}
          onSelectTag={(nextTag) => onUpdateTags?.([...tags, nextTag])}
          workspaceTags={workspaceTags}
        />
      )}
      {!canEdit && tags.length === 0 ? emptyFallback : null}
    </div>
  );
}
