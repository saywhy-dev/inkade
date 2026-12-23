import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { MobileHeader, MobileScreen } from "../src/components/native/index.ts";
import { LibraryTrashList } from "../src/features/library/LibraryTrashList.tsx";
import { selectActiveSpaces } from "../src/lib/view-models.ts";
import { useMobileBackAction } from "../src/navigation/mobile-navigation.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../src/providers/workspace-data-adapter-context.ts";
import { isMobileWorkspaceQueryEnabled } from "../src/shell/mobile-session-mode.ts";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../src/store/app-store.ts";

const EMPTY_SPACES: readonly Space[] = [];

/**
 * Dedicated Trash destination (`/trash`) moved out of Library's primary filter strip so users
 * cannot confuse trashed documents with active Library views.
 */
export default function TrashRouteScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const connectionGate = useRequireMobileConnection();
  const adapter = useMobileWorkspaceDataAdapter();
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const spacesQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.spaces.list({ includeArchived: false }),
    EMPTY_SPACES,
    "trash-spaces",
  );
  const handleBack = useMobileBackAction("/(tabs)/library");

  const spaceById = useMemo(() => {
    const activeSpaces = selectActiveSpaces(spacesQuery.data);
    return new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp]));
  }, [spacesQuery.data]);

  if (connectionGate) return connectionGate;

  return (
    <MobileScreen surface="groupedCanvas" testID="trash-screen">
      <MobileHeader
        variant="detail"
        title={t("trash.title")}
        onBack={handleBack}
        bordered
        testID="trash-header"
      />
      <LibraryTrashList spaceId={null} spaceById={spaceById} bottomPadding={40} />
    </MobileScreen>
  );
}
