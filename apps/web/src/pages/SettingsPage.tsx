import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout } from "@inkade/ui";
import { Navigate, useNavigate } from "@tanstack/react-router";
import type React from "react";
import { Suspense } from "react";
import { getSettingsSectionEntry, SETTINGS_SECTION_REGISTRY } from "./settings/registry.ts";
import { SettingsLayout } from "./settings/SettingsLayout.tsx";
import { SettingsGroupSkeleton } from "./settings/SettingsSkeletons.tsx";
import {
  DEFAULT_WORKSPACE_SECTION,
  isPersonalSettingsSection,
  isValidOrAliasedSettingsSection,
  resolveSettingsSection,
  SETTINGS_SCOPE_LABEL_KEYS,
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
  onOpenFullPage,
  onOpenWorkspaceSettings,
  onSelectSection,
}: {
  readonly activeSection: SettingsSectionId;
  readonly onClose: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly onOpenWorkspaceSettings: () => void;
  readonly onSelectSection: (nextSection: SettingsSectionId) => void;
}): React.ReactElement {
  return (
    <SettingsLayout
      activeSection={activeSection}
      mode="modal"
      onClose={onClose}
      onOpenFullPage={onOpenFullPage ?? onOpenWorkspaceSettings}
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

function UnknownSettingsSectionNotice({
  rawSection,
  onSelectSection,
}: {
  readonly rawSection: string;
  readonly onSelectSection: (section: SettingsSectionId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-4" data-testid="settings-unknown-section">
      <InlineCallout
        actions={
          <Button
            onClick={() => onSelectSection(DEFAULT_WORKSPACE_SECTION)}
            size="xs"
            type="button"
            variant="outline"
          >
            {t("settings.unknownSectionBackBtn")}
          </Button>
        }
        title={t("settings.unknownSectionTitle")}
        tone="warning"
      >
        {t("settings.unknownSectionDesc", { section: rawSection })}
      </InlineCallout>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {SETTINGS_SECTION_REGISTRY.map((entry) => (
          <Button
            className="h-auto justify-between px-3 py-2 text-left"
            key={entry.id}
            onClick={() => onSelectSection(entry.id)}
            type="button"
            variant="outline"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <entry.Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{t(entry.labelKey)}</span>
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {t(SETTINGS_SCOPE_LABEL_KEYS[entry.scope])}
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * Track B — Full-Page Workspace Settings (`/settings/$section`).
 * If navigated directly to a personal slug via bookmark, renders all settings groups
 * (Personal + Workspace) so the user never gets trapped in a 4-item island.
 * Unknown section slugs render an explicit recovery screen instead of a blank page.
 */
export function SettingsPage({ section }: SettingsPageProps): React.ReactElement {
  const navigate = useNavigate();
  const legacyMirrorRedirect = resolveLegacyMirrorRedirect(section);
  const isKnown = legacyMirrorRedirect !== null || isValidOrAliasedSettingsSection(section);
  const activeSection = legacyMirrorRedirect ?? resolveSettingsSection(section);
  const track = !isKnown || isPersonalSettingsSection(activeSection) ? undefined : "workspace";

  if (legacyMirrorRedirect) {
    return <Navigate params={{ section: legacyMirrorRedirect }} replace to="/settings/$section" />;
  }

  const handleNavigateSection = (next: SettingsSectionId): void => {
    void navigate({ to: "/settings/$section", params: { section: next }, replace: true });
  };

  return (
    <SettingsLayout activeSection={activeSection} track={track}>
      {isKnown ? (
        renderSettingsSection(activeSection, handleNavigateSection)
      ) : (
        <UnknownSettingsSectionNotice
          onSelectSection={handleNavigateSection}
          rawSection={section ? section : ""}
        />
      )}
    </SettingsLayout>
  );
}
