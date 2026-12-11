import type { DocumentId, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, DialogFooter, DialogPanel, Input, cn } from "@inkade/ui";
import type React from "react";

export interface ContextPackEditorFormProps {
  readonly packName: string;
  readonly packSlug: string;
  readonly packDesc: string;
  readonly packMaxTokens: string;
  readonly packRecentDays: string;
  readonly packTagsText: string;
  readonly packSpaceIds: readonly SpaceId[];
  readonly packPinnedDocIds: readonly DocumentId[];
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentSummary[];
  readonly saving: boolean;
  readonly onChangeName: (val: string) => void;
  readonly onChangeSlug: (val: string) => void;
  readonly onChangeDesc: (val: string) => void;
  readonly onChangeMaxTokens: (val: string) => void;
  readonly onChangeRecentDays: (val: string) => void;
  readonly onChangeTagsText: (val: string) => void;
  readonly onToggleSpace: (spaceId: SpaceId) => void;
  readonly onTogglePinnedDoc: (docId: DocumentId) => void;
  readonly onCancel: () => void;
  readonly onSubmit: (e: React.FormEvent) => void;
}

function ContextPackTargetSelectors({
  spaces,
  docs,
  packSpaceIds,
  packPinnedDocIds,
  onToggleSpace,
  onTogglePinnedDoc,
}: {
  readonly spaces: readonly Space[];
  readonly docs: readonly DocumentSummary[];
  readonly packSpaceIds: readonly SpaceId[];
  readonly packPinnedDocIds: readonly DocumentId[];
  readonly onToggleSpace: (spaceId: SpaceId) => void;
  readonly onTogglePinnedDoc: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("connect.packSpacesLabel")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {spaces.map((space) => {
            const picked = packSpaceIds.includes(space.id);
            return (
              <button
                className={cn(
                  "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                  picked
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
                key={space.id}
                onClick={() => onToggleSpace(space.id)}
                type="button"
              >
                {space.name}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("connect.packPinnedLabel")}
        </span>
        <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
          {docs.slice(0, 30).map((doc) => {
            const picked = packPinnedDocIds.includes(doc.id);
            return (
              <button
                className={cn(
                  "max-w-44 cursor-pointer truncate rounded-md border px-2 py-0.5 text-xs transition-colors duration-[var(--duration-micro)]",
                  picked
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
                key={doc.id}
                onClick={() => onTogglePinnedDoc(doc.id)}
                type="button"
              >
                <span className="truncate">{doc.title}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function ContextPackEditorForm({
  packName,
  packSlug,
  packDesc,
  packMaxTokens,
  packRecentDays,
  packTagsText,
  packSpaceIds,
  packPinnedDocIds,
  spaces,
  docs,
  saving,
  onChangeName,
  onChangeSlug,
  onChangeDesc,
  onChangeMaxTokens,
  onChangeRecentDays,
  onChangeTagsText,
  onToggleSpace,
  onTogglePinnedDoc,
  onCancel,
  onSubmit,
}: ContextPackEditorFormProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <form onSubmit={onSubmit}>
      <DialogPanel className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packNameLabel")}</span>
            <Input
              aria-label={t("connect.packNameLabel")}
              onChange={(e) => onChangeName(e.target.value)}
              placeholder={t("connect.packNamePlaceholder")}
              required
              size="sm"
              value={packName}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packSlugLabel")}</span>
            <Input
              aria-label={t("connect.packSlugLabel")}
              onChange={(e) => onChangeSlug(e.target.value)}
              placeholder={t("connect.packSlugPlaceholder")}
              size="sm"
              value={packSlug}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packDescLabel")}</span>
          <Input
            aria-label={t("connect.packDescLabel")}
            onChange={(e) => onChangeDesc(e.target.value)}
            placeholder={t("connect.packDescPlaceholder")}
            size="sm"
            value={packDesc}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packBudgetLabel")}</span>
            <Input
              aria-label={t("connect.packBudgetLabel")}
              max={200000}
              min={500}
              onChange={(e) => onChangeMaxTokens(e.target.value)}
              size="sm"
              type="number"
              value={packMaxTokens}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packRecentDaysLabel")}</span>
            <Input
              aria-label={t("connect.packRecentDaysLabel")}
              max={3650}
              min={1}
              onChange={(e) => onChangeRecentDays(e.target.value)}
              size="sm"
              type="number"
              value={packRecentDays}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("connect.packTagsLabel")}</span>
            <Input
              aria-label={t("connect.packTagsLabel")}
              onChange={(e) => onChangeTagsText(e.target.value)}
              size="sm"
              value={packTagsText}
            />
          </div>
        </div>

        <ContextPackTargetSelectors
          docs={docs}
          onTogglePinnedDoc={onTogglePinnedDoc}
          onToggleSpace={onToggleSpace}
          packPinnedDocIds={packPinnedDocIds}
          packSpaceIds={packSpaceIds}
          spaces={spaces}
        />
      </DialogPanel>

      <DialogFooter>
        <Button onClick={onCancel} size="sm" type="button" variant="outline">
          {t("connect.cancelPackBtn")}
        </Button>
        <Button disabled={!packName.trim()} loading={saving} size="sm" type="submit">
          {t("connect.savePackBtn")}
        </Button>
      </DialogFooter>
    </form>
  );
}
