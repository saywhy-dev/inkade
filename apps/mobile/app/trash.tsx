import type { Space, SpaceId } from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/client-runtime";
import React, { useCallback, useMemo } from "react";
import { MobileHeader, MobileScreen } from "../src/components/native/index.ts";
import { LibraryTrashList } from "../src/features/library/LibraryTrashList.tsx";
import { selectActiveSpaces } from "../src/lib/view-models.ts";
import { useMobileBackAction } from "../src/navigation/mobile-navigation.ts";
import { useOptionalLocalVaultSession } from "../src/providers/MobileSdkSyncProvider.tsx";
import { readLocalVaultSpaces, useLocalVaultReplicaValue } from "../src/shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../src/shell/mobile-session-mode.ts";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../src/store/app-store.ts";

/**
 * Dedicated Trash destination (`/trash`) moved out of Library's primary filter strip so users
 * cannot confuse trashed documents with active Library views.
 */
export default function TrashRouteScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const connectionGate = useRequireMobileConnection();
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const localVaultSession = useOptionalLocalVaultSession();
  const spacesQuery = useInkadeSpaces({ enabled: !isLocalOnly && isConnected });
  const readTrashSpaces = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const localSpaces = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    readTrashSpaces,
    [],
    "trash-spaces",
  );
  const handleBack = useMobileBackAction("/(tabs)/library");

  const spaceById = useMemo(() => {
    let source: readonly Space[] = localSpaces.data;
    if (!isLocalOnly) {
      source = spacesQuery.data ? spacesQuery.data : [];
    }
    const activeSpaces = selectActiveSpaces(source);
    return new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp]));
  }, [isLocalOnly, localSpaces.data, spacesQuery.data]);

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
