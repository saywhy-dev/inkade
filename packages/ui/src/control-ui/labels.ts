import { useInkadeTranslation } from "@inkade/i18n";
import { useMemo } from "react";

/** i18n keys backing Control UI's hardcoded English defaults. */
export const CONTROL_UI_LABEL_KEYS = {
  close: "controlUi.close",
  commandNoResults: "controlUi.commandNoResults",
  commandTryDifferentSearch: "controlUi.commandTryDifferentSearch",
  previous: "controlUi.previous",
  next: "controlUi.next",
  copied: "controlUi.copied",
  copy: "controlUi.copy",
  copyFailed: "controlUi.copyFailed",
  loading: "controlUi.loading",
  notifications: "controlUi.notifications",
  dismissNotification: "controlUi.dismissNotification",
  emptyDiff: "controlUi.emptyDiff",
  expandLines: "controlUi.expandLines",
  hiddenLines: "controlUi.hiddenLines",
  notificationSuccess: "controlUi.notificationSuccess",
  notificationError: "controlUi.notificationError",
  notificationWarning: "controlUi.notificationWarning",
  notificationInfo: "controlUi.notificationInfo",
} as const;

export type ControlUiLabelName = keyof typeof CONTROL_UI_LABEL_KEYS;
export type ControlUiLabelKey = (typeof CONTROL_UI_LABEL_KEYS)[ControlUiLabelName];
export type ControlUiLabels = Readonly<Record<ControlUiLabelName, string>>;

type ControlUiTranslate = (key: ControlUiLabelKey) => string;

export function buildControlUiLabels(t: ControlUiTranslate): ControlUiLabels {
  const entries = (
    Object.entries(CONTROL_UI_LABEL_KEYS) as ReadonlyArray<readonly [ControlUiLabelName, ControlUiLabelKey]>
  ).map(([name, key]) => [name, t(key)] as const);
  return Object.fromEntries(entries) as ControlUiLabels;
}

export function useControlUiLabels(): ControlUiLabels {
  const { t } = useInkadeTranslation();
  // `t` is stable across re-renders (react-i18next re-binds it only on language change), so the 18
  // translated labels are built once per language instead of on every render of every adapter.
  return useMemo(() => buildControlUiLabels(t), [t]);
}
