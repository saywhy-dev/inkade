import type { UserId, WorkspaceMember } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { UserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { EntityPickerPopover, type EntityPickerOption } from "../EntityPickerPopover.tsx";
import {
  PICKER_NONE_VALUE,
  PickerSelectTrigger,
  type DomainPickerBaseProps,
} from "./picker-shared.tsx";

export interface MemberPickerProps extends DomainPickerBaseProps {
  readonly members: readonly WorkspaceMember[];
  readonly value: UserId | null;
  readonly onChange: (value: UserId | null) => void;
  readonly allowClear?: boolean | undefined;
  readonly clearLabel?: string | undefined;
}

function MemberInitialGlyph({ name }: { readonly name: string }): React.ReactElement {
  const initial = name.trim().slice(0, 1).toUpperCase();
  if (!initial) return <UserIcon className="size-3.5 text-muted-foreground" />;
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-primary/12 text-[10px] font-semibold text-primary"
    >
      {initial}
    </span>
  );
}

/** Domain workspace Member picker built on `EntityPickerPopover`. */
export function MemberPicker({
  members,
  value,
  onChange,
  allowClear = true,
  clearLabel,
  trigger,
  placeholder,
  ariaLabel,
  testId,
  size = "xs",
  variant = "outline",
  className,
  popupClassName,
  disabled = false,
  align = "start",
  side = "bottom",
  searchMode = "auto",
  open,
  onOpenChange,
}: MemberPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedClearLabel = clearLabel ?? t("tasks.unassignedOption");

  const selectedMember = useMemo(
    () => (value ? (members.find((m) => m.userId === value) ?? null) : null),
    [members, value],
  );

  const options = useMemo<readonly EntityPickerOption<string>[]>(() => {
    const items: EntityPickerOption<string>[] = members.map((member) => ({
      value: member.userId,
      label: member.name,
      description: member.email || undefined,
      keywords: member.email || undefined,
      icon: <MemberInitialGlyph name={member.name} />,
    }));
    if (allowClear) {
      items.unshift({
        value: PICKER_NONE_VALUE,
        label: resolvedClearLabel,
        skipValueMatch: true,
      });
    }
    return items;
  }, [allowClear, members, resolvedClearLabel]);

  const resolvedTrigger = trigger ?? (
    <PickerSelectTrigger
      ariaLabel={ariaLabel ?? t("tasks.assigneeLabel")}
      className={className}
      disabled={disabled}
      isPlaceholder={!selectedMember}
      label={selectedMember ? selectedMember.name : (placeholder ?? resolvedClearLabel)}
      leading={<UserIcon className="size-3.5 shrink-0 text-muted-foreground" />}
      size={size}
      testId={testId}
      variant={variant}
    />
  );

  return (
    <EntityPickerPopover<string>
      align={align}
      disabled={disabled}
      emptyLabel={t("common.pickerEmpty")}
      onChange={(next) => onChange(next === PICKER_NONE_VALUE ? null : (next as UserId))}
      onOpenChange={onOpenChange}
      open={open}
      options={options}
      popupClassName={popupClassName}
      searchableCount={members.length}
      searchMode={searchMode}
      searchPlaceholder={t("common.pickerSearchPlaceholder")}
      side={side}
      testId={testId ? `${testId}-popover` : undefined}
      trigger={resolvedTrigger}
      value={allowClear ? (value ?? PICKER_NONE_VALUE) : value}
    />
  );
}
