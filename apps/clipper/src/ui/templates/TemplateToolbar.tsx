import { useInkadeTranslation } from "@inkade/i18n";
import { ConfirmActionDialog, InlineCallout, SettingsSectionHeader } from "@inkade/ui/composites";
import {
  CloudDownloadIcon,
  CloudUploadIcon,
  DownloadIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  UploadIcon,
} from "@inkade/ui/icons";
import {
  Button,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@inkade/ui/primitives";
import { useRef, useState } from "react";
import type React from "react";

export interface TemplateToolbarProps {
  readonly hasClient: boolean;
  readonly syncing: boolean;
  readonly pendingSwitchId: string | null;
  readonly onCreateTemplate: () => void;
  readonly onExportJson: () => void;
  readonly onImportJson: (event: React.ChangeEvent<HTMLInputElement>) => void;
  readonly onPushCloud: () => void;
  readonly onPullCloud: () => void;
  readonly onResetBuiltins: () => void;
  readonly onConfirmSaveAndSwitch: () => void;
  readonly onDiscardAndSwitch: () => void;
  readonly onCancelSwitch: () => void;
}

export function TemplateToolbar({
  hasClient,
  syncing,
  pendingSwitchId,
  onCreateTemplate,
  onExportJson,
  onImportJson,
  onPushCloud,
  onPullCloud,
  onResetBuiltins,
  onConfirmSaveAndSwitch,
  onDiscardAndSwitch,
  onCancelSwitch,
}: TemplateToolbarProps) {
  const { t } = useInkadeTranslation();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SettingsSectionHeader
          description={t("clipper.templateStudioDesc")}
          title={t("clipper.templatesHeading")}
        />
        <div className="flex shrink-0 items-center gap-1.5">
          <Button onClick={onCreateTemplate} size="sm" type="button">
            <PlusIcon className="size-3.5" />
            <span>{t("clipper.templateNewBtn")}</span>
          </Button>

          <Menu>
            <MenuTrigger
              render={
                <Button disabled={!hasClient || syncing} size="sm" type="button" variant="outline">
                  <CloudUploadIcon className="size-3.5" />
                  <span>{t("clipper.templateCloudSyncMenuBtn")}</span>
                </Button>
              }
            />
            <MenuPopup align="end">
              <MenuItem disabled={!hasClient || syncing} onClick={onPushCloud}>
                <CloudUploadIcon className="size-3.5" />
                <span>{t("clipper.templatePushCloudBtn")}</span>
              </MenuItem>
              <MenuItem disabled={!hasClient || syncing} onClick={onPullCloud}>
                <CloudDownloadIcon className="size-3.5" />
                <span>{t("clipper.templatePullCloudBtn")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>

          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={t("clipper.templateMoreActionsAria")}
                  size="icon-sm"
                  title={t("clipper.templateMoreActionsAria")}
                  type="button"
                  variant="outline"
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </Button>
              }
            />
            <MenuPopup align="end">
              <MenuItem onClick={onExportJson}>
                <DownloadIcon className="size-3.5" />
                <span>{t("clipper.templateExportBtn")}</span>
              </MenuItem>
              <MenuItem onClick={() => fileInputRef.current?.click()}>
                <UploadIcon className="size-3.5" />
                <span>{t("clipper.templateImportBtn")}</span>
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                className="text-[var(--destructive-text)]"
                onClick={() => setResetDialogOpen(true)}
              >
                <RotateCcwIcon className="size-3.5" />
                <span>{t("clipper.templateResetDefaultsBtn")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>

          <Input
            accept="application/json"
            className="hidden"
            onChange={onImportJson}
            ref={fileInputRef}
            type="file"
          />
        </div>
      </div>

      {pendingSwitchId ? (
        <InlineCallout
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <Button onClick={onConfirmSaveAndSwitch} size="xs" type="button">
                {t("clipper.templateSaveAndSwitchBtn")}
              </Button>
              <Button onClick={onDiscardAndSwitch} size="xs" type="button" variant="outline">
                {t("clipper.templateDiscardSwitchBtn")}
              </Button>
              <Button onClick={onCancelSwitch} size="xs" type="button" variant="ghost">
                {t("common.cancel")}
              </Button>
            </div>
          }
          tone="warning"
        >
          {t("clipper.templateUnsavedSwitchConfirm")}
        </InlineCallout>
      ) : null}

      <ConfirmActionDialog
        confirmLabel={t("clipper.templateResetDefaultsBtn")}
        description={t("clipper.templateResetConfirmDesc")}
        destructive
        onConfirm={() => {
          setResetDialogOpen(false);
          onResetBuiltins();
        }}
        onOpenChange={setResetDialogOpen}
        open={resetDialogOpen}
        title={t("clipper.templateResetConfirmTitle")}
      />
    </div>
  );
}
