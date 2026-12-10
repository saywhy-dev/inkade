import { useNavigate } from "@tanstack/react-router";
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
      onOpenWorkspaceSettings={onOpenWorkspaceSettings}
      onSelectSection={onSelectSection}
      track="personal"
    >
      {renderSettingsSection(activeSection, onSelectSection)}
    </SettingsLayout>
  );
}

/**
 * Track B — Full-Page Workspace Settings (`/settings/$section`).
 * If navigated directly to a personal slug via bookmark, gracefully renders its track.
 */
export function SettingsPage({ section }: SettingsPageProps): React.ReactElement {
  const navigate = useNavigate();
  const activeSection = resolveSettingsSection(section);
  const track = isPersonalSettingsSection(activeSection) ? "personal" : "workspace";

  return (
    <SettingsLayout activeSection={activeSection} track={track}>
      {renderSettingsSection(activeSection, (next) => {
        void navigate({ to: "/settings/$section", params: { section: next } });
      })}
    </SettingsLayout>
  );
}
