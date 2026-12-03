import { useInkadeTranslation } from "@inkade/i18n";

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
export type ControlUiLabels = Readonly<Record<ControlUiLabelName, string>>;

type ControlUiTranslate = (
  key: (typeof CONTROL_UI_LABEL_KEYS)[ControlUiLabelName],
  options?: Record<string, unknown>,
) => string;

export function buildControlUiLabels(t: ControlUiTranslate): ControlUiLabels {
  return {
    close: t(CONTROL_UI_LABEL_KEYS.close),
    commandNoResults: t(CONTROL_UI_LABEL_KEYS.commandNoResults),
    commandTryDifferentSearch: t(CONTROL_UI_LABEL_KEYS.commandTryDifferentSearch),
    previous: t(CONTROL_UI_LABEL_KEYS.previous),
    next: t(CONTROL_UI_LABEL_KEYS.next),
    copied: t(CONTROL_UI_LABEL_KEYS.copied),
    copy: t(CONTROL_UI_LABEL_KEYS.copy),
    copyFailed: t(CONTROL_UI_LABEL_KEYS.copyFailed),
    loading: t(CONTROL_UI_LABEL_KEYS.loading),
    notifications: t(CONTROL_UI_LABEL_KEYS.notifications),
    dismissNotification: t(CONTROL_UI_LABEL_KEYS.dismissNotification),
    emptyDiff: t(CONTROL_UI_LABEL_KEYS.emptyDiff),
    expandLines: t(CONTROL_UI_LABEL_KEYS.expandLines),
    hiddenLines: t(CONTROL_UI_LABEL_KEYS.hiddenLines),
    notificationSuccess: t(CONTROL_UI_LABEL_KEYS.notificationSuccess),
    notificationError: t(CONTROL_UI_LABEL_KEYS.notificationError),
    notificationWarning: t(CONTROL_UI_LABEL_KEYS.notificationWarning),
    notificationInfo: t(CONTROL_UI_LABEL_KEYS.notificationInfo),
  };
}

export function useControlUiLabels(): ControlUiLabels {
  const { t } = useInkadeTranslation();
  // i18next's typed TFunction rejects an optional options bag under exactOptionalPropertyTypes.
  const translate = t as unknown as (
    key: (typeof CONTROL_UI_LABEL_KEYS)[ControlUiLabelName],
    options?: Record<string, unknown>,
  ) => string;
  return buildControlUiLabels(translate);
}
