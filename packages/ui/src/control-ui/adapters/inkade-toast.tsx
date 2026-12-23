"use client";

import { Toast as BaseToast } from "@base-ui/react/toast";
import { PopupCloseButton } from "@ctrl-ui/react/popup-parts";
import { toastManager, type ToasterProps as CuToasterProps } from "@ctrl-ui/react/ui/toast";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CloseCircleIcon,
  InfoCircleIcon,
} from "../../icons/index.ts";
import type React from "react";
import { splitInkadePortalScopeAttrs } from "../../lib/overlay-scope-core.tsx";
import { useInkadePortalScope } from "../../lib/overlay-scope.tsx";
import { cn } from "../../lib/utils.ts";
import { useControlUiLabels } from "../labels.ts";
import { Button } from "./inkade-button.tsx";
import { Spinner } from "./inkade-spinner.tsx";

export { toastManager };

export type ToastProviderProps = Omit<CuToasterProps, "label" | "closeLabel"> & {
  children: React.ReactNode;
};

type ToastStatusType = "success" | "error" | "warning" | "info";

function renderStatusIcon(type: string | undefined): React.ReactElement | null {
  if (type === "loading") return <Spinner size="sm" />;
  switch (type) {
    case "success":
      return <CheckCircleIcon aria-hidden="true" />;
    case "error":
      return <CloseCircleIcon aria-hidden="true" />;
    case "warning":
      return <AlertTriangleIcon aria-hidden="true" />;
    case "info":
      return <InfoCircleIcon aria-hidden="true" />;
    default:
      return null;
  }
}

function isToastStatusType(type: string | undefined): type is ToastStatusType {
  return type === "success" || type === "error" || type === "warning" || type === "info";
}

function ToastList({
  rootStyle,
  indicatorStyle,
  actionStyle,
  closeStyle,
  closeLabel,
  statusLabels,
}: {
  readonly rootStyle?: React.CSSProperties | undefined;
  readonly indicatorStyle?: React.CSSProperties | undefined;
  readonly actionStyle?: React.CSSProperties | undefined;
  readonly closeStyle?: React.CSSProperties | undefined;
  readonly closeLabel: string;
  readonly statusLabels: Readonly<Record<ToastStatusType | "loading", string>>;
}): React.ReactElement[] {
  const { toasts } = BaseToast.useToastManager();
  return toasts.map((entry) => {
    const status = entry.type === "loading" || isToastStatusType(entry.type) ? entry.type : undefined;
    const statusPrefix = status ? (
      <span className="sr-only">{`${statusLabels[status]}: `}</span>
    ) : null;
    const title = entry.title || entry.description;
    const description = entry.title ? entry.description : null;
    const indicatorGlyph = status ? renderStatusIcon(status) : null;

    return (
      <BaseToast.Root
        className={cn(
          "[--gap:0.75rem] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]",
          "absolute end-0 bottom-0 z-[calc(var(--z-toast)-var(--toast-index))] h-[var(--height)] w-full select-none data-[expanded]:h-[var(--toast-height)]",
          "after:absolute after:top-full after:start-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
        )}
        data-control-family="popup"
        data-control-ui="toast"
        data-popup-kind="toast"
        data-popup-part="surface"
        data-slot="root"
        data-surface="floating"
        data-type={entry.type ?? "message"}
        key={entry.id}
        style={rootStyle}
        toast={entry}
      >
        <BaseToast.Content
          className="flex items-start"
          data-control-family="popup"
          data-control-ui="toast"
          data-popup-kind="toast"
          data-slot="content"
        >
          {indicatorGlyph ? (
            <span
              aria-hidden="true"
              className="shrink-0"
              data-control-family="popup"
              data-control-ui="toast"
              data-popup-kind="toast"
              data-slot="indicator"
              style={indicatorStyle}
            >
              {indicatorGlyph}
            </span>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col">
            {title ? (
              <BaseToast.Title
                data-control-family="popup"
                data-control-ui="toast"
                data-popup-kind="toast"
                data-slot="title"
              >
                {statusPrefix}
                {title}
              </BaseToast.Title>
            ) : null}
            {description ? (
              <BaseToast.Description
                data-control-family="popup"
                data-control-ui="toast"
                data-popup-kind="toast"
                data-slot="description"
              >
                {description}
              </BaseToast.Description>
            ) : null}
          </div>
          {entry.actionProps ? (
            <BaseToast.Action
              onClick={(event) => {
                if (!event.defaultPrevented) toastManager.close(entry.id);
              }}
              render={(renderProps) => {
                const { style: buttonStyle, ...restProps } =
                  renderProps as React.ComponentPropsWithoutRef<typeof Button>;
                return (
                  <Button
                    {...restProps}
                    data-popup-kind="toast"
                    data-popup-part="action"
                    size="xs"
                    variant="outline"
                    {...(buttonStyle !== undefined ? { style: buttonStyle } : {})}
                  />
                );
              }}
              style={actionStyle}
            />
          ) : null}
          <BaseToast.Close
            render={(renderProps) => {
              const { style: closeBtnStyle, ...restProps } =
                renderProps as React.ComponentPropsWithoutRef<typeof PopupCloseButton>;
              return (
                <PopupCloseButton
                  {...restProps}
                  data-popup-kind="toast"
                  label={closeLabel}
                  variant="quiet"
                  {...(closeBtnStyle !== undefined ? { style: closeBtnStyle } : {})}
                />
              );
            }}
            style={closeStyle}
          />
        </BaseToast.Content>
      </BaseToast.Root>
    );
  });
}

/** Single Control UI toast engine for the whole app. Toasts are pinned bottom-end by Control UI. */
export function ToastProvider({
  children,
  className,
  timeout,
  limit,
  rootStyle,
  indicatorStyle,
  actionStyle,
  closeStyle,
  errorLabel,
  infoLabel,
  loadingLabel,
  successLabel,
  warningLabel,
}: ToastProviderProps): React.ReactElement {
  const labels = useControlUiLabels();
  const { scopeAttrs } = useInkadePortalScope();
  const { sepiaClassName, dataAttrs, portalProps } = splitInkadePortalScopeAttrs(scopeAttrs);

  return (
    <>
      {children}
      <BaseToast.Provider limit={limit} timeout={timeout} toastManager={toastManager}>
        <BaseToast.Portal {...portalProps}>
          <BaseToast.Viewport
            aria-label={labels.notifications}
            data-control-family="popup"
            data-control-ui="toast"
            data-popup-kind="toast"
            data-slot="viewport"
            {...dataAttrs}
            className={cn(
              "fixed end-4 bottom-[max(--spacing(4),env(safe-area-inset-bottom))] z-[calc(var(--z-toast)+40)] mx-auto w-[calc(100vw-2rem)] sm:end-6 sm:bottom-[max(--spacing(6),env(safe-area-inset-bottom))] sm:w-[22.5rem]",
              sepiaClassName,
              className,
            )}
          >
            <ToastList
              actionStyle={actionStyle}
              closeLabel={labels.dismissNotification}
              closeStyle={closeStyle}
              indicatorStyle={indicatorStyle}
              rootStyle={rootStyle}
              statusLabels={{
                success: successLabel ?? labels.notificationSuccess,
                error: errorLabel ?? labels.notificationError,
                warning: warningLabel ?? labels.notificationWarning,
                info: infoLabel ?? labels.notificationInfo,
                loading: loadingLabel ?? labels.loading,
              }}
            />
          </BaseToast.Viewport>
        </BaseToast.Portal>
      </BaseToast.Provider>
    </>
  );
}
