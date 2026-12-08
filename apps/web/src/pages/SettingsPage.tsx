import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { Suspense } from "react";
import { getSettingsSectionEntry } from "./settings/registry.ts";
import { SettingsLayout } from "./settings/SettingsLayout.tsx";
import { SettingsGroupSkeleton } from "./settings/SettingsSkeletons.tsx";
import { resolveSettingsSection, type SettingsSectionId } from "./settings/types.ts";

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
  onOpenFullPage,
  onSelectSection,
}: {
  readonly activeSection: SettingsSectionId;
  readonly onClose: () => void;
  readonly onOpenFullPage: () => void;
  readonly onSelectSection: (nextSection: SettingsSectionId) => void;
}): React.ReactElement {
  return (
    <SettingsLayout
      activeSection={activeSection}
      mode="modal"
      onClose={onClose}
      onOpenFullPage={onOpenFullPage}
      onSelectSection={onSelectSection}
    >
      {renderSettingsSection(activeSection, onSelectSection)}
    </SettingsLayout>
  );
}

export function SettingsPage({ section }: SettingsPageProps): React.ReactElement {
  const navigate = useNavigate();
  const activeSection = resolveSettingsSection(section);

  return (
    <SettingsLayout activeSection={activeSection}>
      {renderSettingsSection(activeSection, (next) => {
        void navigate({ to: "/settings/$section", params: { section: next } });
      })}
    </SettingsLayout>
  );
}
