import type { WorkspaceTagEntry } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import {
  cn,
  TAG_OVERFLOW_PILL_BASE_CLASS,
  TAG_OVERFLOW_PILL_SIZE_CLASS,
  TagPill,
} from "@inkade/ui";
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
  const pillSize = isStrip ? "md" : "sm";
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
          <TagPill
            color={hue}
            key={tag}
            onClick={onNavigateTag ? () => onNavigateTag(tag) : undefined}
            onRemove={
              canEdit
                ? () =>
                    onUpdateTags?.(
                      tags.filter((item) => normalizeTagLookupKey(item) !== normalizeTagLookupKey(tag)),
                    )
                : undefined
            }
            removeLabel={canEdit ? t("document.removeTagAria", { tag }) : undefined}
            size={pillSize}
            tag={tag}
          />
        );
      })}
      {hiddenStripTagCount > 0 ? (
        <button
          className={cn(
            TAG_OVERFLOW_PILL_BASE_CLASS,
            TAG_OVERFLOW_PILL_SIZE_CLASS[pillSize],
            "cursor-pointer transition-colors hover:bg-muted hover:text-foreground",
          )}
          data-slot="tag-list-overflow"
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
          onSelectTags={(nextTags) => {
            const existingKeys = new Set(tags.map(normalizeTagLookupKey));
            const appended: string[] = [];
            for (const candidate of nextTags) {
              const key = normalizeTagLookupKey(candidate);
              if (!key || existingKeys.has(key)) continue;
              existingKeys.add(key);
              appended.push(candidate);
            }
            if (appended.length > 0) onUpdateTags?.([...tags, ...appended]);
          }}
          workspaceTags={workspaceTags}
        />
      )}
      {!canEdit && tags.length === 0 ? emptyFallback : null}
    </div>
  );
}
