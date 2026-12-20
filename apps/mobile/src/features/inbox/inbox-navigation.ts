import type { EntityRef } from "@inkade/core";
import type { ImperativeRouter } from "expo-router";
import type { MobileInboxCommentReplyEntry } from "./inbox-helpers.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileSpaceRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";

/**
 * Navigates directly from Inbox to the target native entity route without intermediary routes.
 */
export function navigateToInboxTargetEntity(
  router: Pick<ImperativeRouter, "push">,
  target: EntityRef,
  options?: { readonly reviewDiff?: boolean | undefined },
): void {
  if (target.entityType === "document") {
    router.push(
      buildMobileDocumentRoutePath(target.entityId, {
        reviewDiff: options?.reviewDiff,
      }),
    );
    return;
  }
  if (target.entityType === "task") {
    router.push(buildMobileTaskRoutePath(target.entityId));
    return;
  }
  if (target.entityType === "project") {
    router.push(buildMobileProjectRoutePath(target.entityId));
    return;
  }
  if (target.entityType === "space") {
    router.push(buildMobileSpaceRoutePath(target.entityId));
  }
}

/**
 * Navigates from an Inbox comment-reply item directly to the target entity anchored on the comment.
 */
export function navigateFromInboxCommentReply(
  router: Pick<ImperativeRouter, "push">,
  entry: MobileInboxCommentReplyEntry,
): void {
  const reply = entry.reply;
  if (reply.targetType === "document") {
    router.push(
      buildMobileDocumentRoutePath(reply.targetId, { commentId: reply.commentId }),
    );
    return;
  }
  if (reply.targetType === "task") {
    router.push(
      buildMobileTaskRoutePath(reply.targetId, {
        commentId: reply.commentId,
      }),
    );
    return;
  }
  if (reply.targetType === "project") {
    router.push(buildMobileProjectRoutePath(reply.targetId));
    return;
  }
  if (reply.targetType === "space") {
    router.push(buildMobileSpaceRoutePath(reply.targetId));
  }
}
