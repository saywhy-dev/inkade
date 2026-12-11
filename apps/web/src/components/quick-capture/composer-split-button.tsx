import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "@inkade/ui";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  MaximizeIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { QuickCaptureCreateIntent, QuickCaptureMode } from "./quick-capture-types.ts";

function ComposerSubmitLabel({ mode }: { readonly mode: QuickCaptureMode }): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (mode === "task") return <span>{t("composer.createTask")}</span>;
  if (mode === "daily") return <span>{t("dialogs.writeToDaily")}</span>;
  if (mode === "inbox") return <span>{t("dialogs.saveToInboxBtn")}</span>;
  return <span>{t("composer.create")}</span>;
}

/** Primary create action plus the create & open / dispatch / expand secondary verbs. */
export function ComposerSplitButton({
  mode,
  pending,
  disabled,
  onSelectIntent,
  onExpandFullPage,
}: {
  readonly mode: QuickCaptureMode;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onSelectIntent: (intent: QuickCaptureCreateIntent) => void;
  readonly onExpandFullPage: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const canDispatch = mode !== "daily";
  return (
    <div className="flex shrink-0 items-stretch" data-testid="quick-capture-split-button">
      <Button className="rounded-r-none px-3" disabled={disabled} loading={pending} size="sm" type="submit">
        <ComposerSubmitLabel mode={mode} />
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("composer.moreActions")}
              className="rounded-l-none border-l border-primary-foreground/20 px-1.5"
              disabled={disabled}
              size="sm"
              title={t("composer.moreActions")}
              type="button"
            />
          }
        >
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuItem onClick={() => onSelectIntent("create")}>
            <ComposerSubmitLabel mode={mode} />
            <MenuShortcut><Kbd>⌘⏎</Kbd></MenuShortcut>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => onSelectIntent("open")}>
            <ArrowUpRightIcon />
            <span>{t("composer.createAndOpen")}</span>
          </MenuItem>
          {canDispatch ? (
            <MenuItem onClick={() => onSelectIntent("dispatch")}>
              <SparklesIcon />
              <span>{t("composer.createAndDispatch")}</span>
            </MenuItem>
          ) : null}
          <MenuSeparator />
          <MenuItem onClick={onExpandFullPage}>
            <MaximizeIcon />
            <span>{t("dialogs.expandToFullDraft")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
