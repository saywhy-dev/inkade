import {
  type ApiTokenId,
  type ApiTokenRecord,
  deriveQuietGovernanceSummary,
  type ExecutionMode,
  quietModeToScopePatch,
  type Space,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Separator,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { AutonomyDial } from "../../../features/agents/AutonomyDial.tsx";
import { ScopeTreePicker } from "../../../features/agents/ScopeTreePicker.tsx";
import { DEFAULT_TOKEN_SCOPE } from "./token-scope-utils.ts";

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

  useEffect(() => {
    if (editingToken) {
      setScope(editingToken.scope);
    }
  }, [editingToken]);

  const summary = useMemo(() => deriveQuietGovernanceSummary(scope), [scope]);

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
              setScope((prev) => ({ ...prev, ...quietModeToScopePatch(mode) }))
            }
            summary={summary}
            value={summary.mode}
            variant="embedded"
          />
          <Separator />
          <ScopeTreePicker
            availableTags={availableTags}
            onChange={setScope}
            spaces={spaces}
            value={scope}
            variant="embedded"
          />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            loading={pending}
            onClick={() => {
              if (editingToken) onSave(editingToken.id, scope);
            }}
          >
            {t("settings.saveImmediately")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
