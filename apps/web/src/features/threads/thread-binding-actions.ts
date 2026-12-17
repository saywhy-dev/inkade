import type { AdeThreadBinding } from "@inkade/core";
import {
  ArchiveIcon,
  CheckCircleIcon,
  CloseCircleIcon,
  EyeIcon,
  PencilIcon,
  RotateCcwIcon,
  UnlinkIcon,
} from "@inkade/ui/icons";
import type React from "react";

export type BindingActionPatch = {
  readonly unreadResult?: boolean;
};

export interface BindingActionDescriptor {
  readonly id:
    | "mark_read"
    | "retry"
    | "mark_completed"
    | "cancel"
    | "release"
    | "rename"
    | "archive"
    | "unbind";
  readonly labelKey:
    | "threads.markRead"
    | "agentControl.awayActionRetry"
    | "threads.markCompleted"
    | "threads.cancelThread"
    | "threads.releaseThread"
    | "threads.renameThread"
    | "threads.archiveThread"
    | "threads.unbindThread";
  readonly Icon: React.ComponentType<{ readonly className?: string | undefined }>;
  readonly whenInMenu: (binding: AdeThreadBinding) => boolean;
  readonly whenInFooter?: ((binding: AdeThreadBinding, hasPendingApproval: boolean) => boolean) | undefined;
  readonly footerVariant?: "ghost" | "outline" | undefined;
  readonly menuVariant?: "destructive" | undefined;
  readonly patch?: BindingActionPatch | undefined;
}

export const BINDING_ACTION_DESCRIPTORS: readonly BindingActionDescriptor[] = [
  {
    id: "mark_read",
    labelKey: "threads.markRead",
    Icon: EyeIcon,
    whenInMenu: (binding) => Boolean(binding.unreadResult),
    whenInFooter: (binding) => Boolean(binding.unreadResult),
    footerVariant: "ghost",
    patch: { unreadResult: false },
  },
  {
    id: "retry",
    labelKey: "agentControl.awayActionRetry",
    Icon: RotateCcwIcon,
    whenInMenu: (binding) =>
      binding.status === "failed" || binding.status === "canceled" || binding.status === "expired",
  },
  {
    id: "mark_completed",
    labelKey: "threads.markCompleted",
    Icon: CheckCircleIcon,
    whenInMenu: (binding) =>
      binding.status !== "completed" && binding.status !== "canceled" && binding.status !== "expired",
    whenInFooter: (binding, hasPendingApproval) =>
      binding.status === "waiting_input" && !hasPendingApproval,
    footerVariant: "outline",
  },
  {
    id: "cancel",
    labelKey: "threads.cancelThread",
    Icon: CloseCircleIcon,
    whenInMenu: (binding) =>
      (binding.status === "queued" || binding.status === "running" || binding.status === "waiting_input") &&
      binding.cancelRequestedAt === null,
  },
  {
    id: "release",
    labelKey: "threads.releaseThread",
    Icon: UnlinkIcon,
    whenInMenu: (binding) => binding.releasedAt === null,
  },
  {
    id: "rename",
    labelKey: "threads.renameThread",
    Icon: PencilIcon,
    whenInMenu: () => true,
  },
  {
    id: "archive",
    labelKey: "threads.archiveThread",
    Icon: ArchiveIcon,
    whenInMenu: (binding) => binding.status !== "archived",
  },
  {
    id: "unbind",
    labelKey: "threads.unbindThread",
    Icon: UnlinkIcon,
    whenInMenu: () => true,
    menuVariant: "destructive",
  },
];
