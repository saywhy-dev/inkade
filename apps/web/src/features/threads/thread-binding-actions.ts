import type { AdeThreadBinding, AdeThreadStatus } from "@inkade/core";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { EyeIcon } from "@solar-icons/react/linear/eye";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { UnlinkIcon } from "@solar-icons/react/linear/unlink";
import type React from "react";

export type BindingActionPatch = {
  readonly status?: AdeThreadStatus;
  readonly unreadResult?: boolean;
};

export interface BindingActionDescriptor {
  readonly id: "mark_read" | "retry" | "mark_completed" | "archive" | "unbind";
  readonly labelKey:
    | "threads.markRead"
    | "agentControl.awayActionRetry"
    | "threads.markCompleted"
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
    Icon: RotateAnticlockwiseIcon,
    whenInMenu: (binding) => binding.status === "failed",
    patch: { status: "queued" },
  },
  {
    id: "mark_completed",
    labelKey: "threads.markCompleted",
    Icon: CheckCircleIcon,
    whenInMenu: (binding) => binding.status !== "completed",
    whenInFooter: (binding, hasPendingApproval) =>
      binding.status === "waiting_input" && !hasPendingApproval,
    footerVariant: "outline",
    patch: { status: "completed", unreadResult: false },
  },
  {
    id: "archive",
    labelKey: "threads.archiveThread",
    Icon: ArchiveIcon,
    whenInMenu: (binding) => binding.status !== "archived",
    patch: { status: "archived" },
  },
  {
    id: "unbind",
    labelKey: "threads.unbindThread",
    Icon: UnlinkIcon,
    whenInMenu: () => true,
    menuVariant: "destructive",
  },
];
