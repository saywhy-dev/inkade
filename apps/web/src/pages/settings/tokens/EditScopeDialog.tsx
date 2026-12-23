import {
  type ApiTokenId,
  type ApiTokenRecord,
  deriveQuietGovernanceSummary,
  type ExecutionMode,
  quietModeToScopePatch,
  type Space,
  TOKEN_PERMISSIONS,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  Separator,
} from "@inkade/ui";
import { ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { AutonomyDial } from "../../../features/agents/AutonomyDial.tsx";
import { ScopeTreePicker } from "../../../features/agents/ScopeTreePicker.tsx";
import { DEFAULT_TOKEN_SCOPE, getScopeConfirmationTransition } from "./token-scope-utils.ts";

export interface EditScopeDialogProps {
  readonly editingToken: ApiTokenRecord | null;
  readonly onClose: () => void;
  readonly spaces: readonly Space[];
  readonly availableTags: readonly string[];
  readonly pending: boolean;
  readonly onSave: (id: ApiTokenId, scope: TokenScope) => void;
}

export function EditScopeDialog({
  editingToken,
  onClose,
  spaces,
  availableTags,
  pending,
  onSave,
}: EditScopeDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [scope, setScope] = useState<TokenScope>(DEFAULT_TOKEN_SCOPE);
  const [allWorkspaceConfirmed, setAllWorkspaceConfirmed] = useState(false);
  const [leftAllWorkspace, setLeftAllWorkspace] = useState(false);

  useEffect(() => {
    if (editingToken) {
      setScope(editingToken.scope);
      setAllWorkspaceConfirmed(false);
      setLeftAllWorkspace(false);
    }
  }, [editingToken]);

  const summary = useMemo(() => deriveQuietGovernanceSummary(scope), [scope]);
  const isSpaceSelectionEmpty = Array.isArray(scope.spaceIds) && scope.spaceIds.length === 0;
  const startedAsAllWorkspaceWrite =
    editingToken?.scope.spaceIds === "*" &&
    editingToken.scope.permission !== TOKEN_PERMISSIONS.byKey.Read;
  const escalatedToAllWorkspace =
    scope.spaceIds === "*" &&
    scope.permission !== TOKEN_PERMISSIONS.byKey.Read &&
    (!startedAsAllWorkspaceWrite || leftAllWorkspace);
  const submitBlocked =
    isSpaceSelectionEmpty || (escalatedToAllWorkspace && !allWorkspaceConfirmed);

  const applyScopeUpdate = (next: TokenScope): void => {
    const transition = getScopeConfirmationTransition(next, startedAsAllWorkspaceWrite);
    if (!transition.requiresConfirmation) {
      setAllWorkspaceConfirmed(false);
      if (transition.markLeftAllWorkspace) setLeftAllWorkspace(true);
    }
    setScope(next);
  };

  return (
    <Dialog onOpenChange={(open) => { if (!open) onClose(); }} open={Boolean(editingToken)}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("settings.hotEditDialogTitle", { name: editingToken?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>{t("settings.hotEditDialogDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <AutonomyDial
            onChange={(mode: ExecutionMode) =>
              applyScopeUpdate({ ...scope, ...quietModeToScopePatch(mode) })
            }
            summary={summary}
            value={summary.mode}
            variant="embedded"
          />
          <Separator />
          <ScopeTreePicker
            availableTags={availableTags}
            onChange={applyScopeUpdate}
            spaces={spaces}
            value={scope}
            variant="embedded"
          />
          {isSpaceSelectionEmpty ? (
            <InlineCallout
              icon={<ShieldWarningIcon />}
              testId="edit-scope-empty-space-warning"
              tone="warning"
            >
              {t("settings.emptySpaceBlockedWarning")}
            </InlineCallout>
          ) : null}
          {escalatedToAllWorkspace ? (
            <div className="flex flex-col gap-2 rounded-lg border border-warning-border bg-warning-subtle/60 p-3">
              <p className="text-xs text-warning-text">{t("settings.allWorkspaceWriteWarning")}</p>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={allWorkspaceConfirmed}
                  data-testid="edit-scope-all-workspace-confirm"
                  onCheckedChange={(checked) => setAllWorkspaceConfirmed(Boolean(checked))}
                />
                <span>{t("settings.allWorkspaceConfirmCheckbox")}</span>
              </label>
            </div>
          ) : null}
          <p className="text-[11px] text-muted-foreground">{t("settings.tokenSaveRetainedHint")}</p>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            disabled={submitBlocked}
            loading={pending}
            onClick={() => {
              if (editingToken && !submitBlocked) onSave(editingToken.id, scope);
            }}
          >
            {t("settings.saveImmediately")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
