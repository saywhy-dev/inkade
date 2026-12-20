import type { EntityRef } from "@inkade/core";
import type { ImperativeRouter } from "expo-router";
import type { MobileInboxCommentReplyEntry } from "./inbox-helpers.ts";
import {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileSpaceRoutePath,
  buildMobileTaskRoutePath,
} from "../../shell/deep-link-mapper.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

/**
 * Navigates directly from Inbox to the target native entity route without intermediary routes.
 */
export function navigateToInboxTargetEntity(
  router: Pick<ImperativeRouter, "push">,
  target: EntityRef,
  options?: { readonly reviewDiff?: boolean | undefined },
): void {
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    router.push(
      buildMobileDocumentRoutePath(target.entityId, {
        reviewDiff: options?.reviewDiff,
      }),
    );
    return;
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    router.push(buildMobileTaskRoutePath(target.entityId));
    return;
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    router.push(buildMobileProjectRoutePath(target.entityId));
    return;
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Space) {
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
  if (reply.targetType === CORE_ENTITY_TYPES.byKey.Document) {
    router.push(
      buildMobileDocumentRoutePath(reply.targetId, { commentId: reply.commentId }),
    );
    return;
  }
  if (reply.targetType === CORE_ENTITY_TYPES.byKey.Task) {
    router.push(
      buildMobileTaskRoutePath(reply.targetId, {
        commentId: reply.commentId,
      }),
    );
    return;
  }
  if (reply.targetType === CORE_ENTITY_TYPES.byKey.Project) {
    router.push(buildMobileProjectRoutePath(reply.targetId));
    return;
  }
  if (reply.targetType === CORE_ENTITY_TYPES.byKey.Space) {
    router.push(buildMobileSpaceRoutePath(reply.targetId));
  }
}
