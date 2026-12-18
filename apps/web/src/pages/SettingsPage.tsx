import { Navigate, useNavigate } from "@tanstack/react-router";
import type React from "react";
import { Suspense } from "react";
import { getSettingsSectionEntry } from "./settings/registry.ts";
import { SettingsLayout } from "./settings/SettingsLayout.tsx";
import { SettingsGroupSkeleton } from "./settings/SettingsSkeletons.tsx";
import {
  isPersonalSettingsSection,
  resolveSettingsSection,
  type SettingsSectionId,
} from "./settings/types.ts";

export interface SettingsPageProps {
  readonly section?: string | undefined;
}

export function renderSettingsSection(
  section: SettingsSectionId,
  onNavigateSection?: (nextSection: SettingsSectionId) => void,
): React.ReactElement {
  return (
    <Suspense fallback={<SettingsGroupSkeleton rows={3} showGroupHeader variant="account" />}>
      {getSettingsSectionEntry(section).render({ onNavigateSection })}
    </Suspense>
  );
}

export function SettingsLayoutAdapter({
  activeSection,
  onClose,
  onOpenWorkspaceSettings,
  onSelectSection,
}: {
  readonly activeSection: SettingsSectionId;
  readonly onClose: () => void;
  readonly onOpenWorkspaceSettings: () => void;
  readonly onSelectSection: (nextSection: SettingsSectionId) => void;
}): React.ReactElement {
  return (
    <SettingsLayout
      activeSection={activeSection}
      mode="modal"
      onClose={onClose}
      onOpenFullPage={onOpenWorkspaceSettings}
      onOpenWorkspaceSettings={onOpenWorkspaceSettings}
      onSelectSection={onSelectSection}
      track="personal"
    >
      {renderSettingsSection(activeSection, onSelectSection)}
    </SettingsLayout>
  );
}

/**
 * `/settings/backup#mirror` is a pre-rebuild deep link into the old combined Backup page.
 * The Markdown mirror card now lives on the Sync page, so redirect that hash there.
 */
export function resolveLegacyMirrorRedirect(
  rawSection: string | undefined,
): SettingsSectionId | null {
  if (typeof window === "undefined") return null;
  if ((rawSection ?? "").trim().toLowerCase() !== "backup") return null;
  const hash = window.location.hash.replace(/^#/, "").trim().toLowerCase();
  return hash === "mirror" ? "sync" : null;
}

/**
 * Track B — Full-Page Workspace Settings (`/settings/$section`).
 * If navigated directly to a personal slug via bookmark, renders all settings groups
 * (Personal + Workspace) so the user never gets trapped in a 4-item island.
 */
export function SettingsPage({ section }: SettingsPageProps): React.ReactElement {
  const navigate = useNavigate();
  const legacyMirrorRedirect = resolveLegacyMirrorRedirect(section);
  const activeSection = legacyMirrorRedirect ?? resolveSettingsSection(section);
  const track = isPersonalSettingsSection(activeSection) ? undefined : "workspace";

  if (legacyMirrorRedirect) {
    return <Navigate params={{ section: legacyMirrorRedirect }} replace to="/settings/$section" />;
  }

  return (
    <SettingsLayout activeSection={activeSection} track={track}>
      {renderSettingsSection(activeSection, (next) => {
        void navigate({ to: "/settings/$section", params: { section: next }, replace: true });
      })}
    </SettingsLayout>
  );
}
