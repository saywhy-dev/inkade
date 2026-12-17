import type { UseMutationResult } from "@tanstack/react-query";
import type {
  CalendarSubId,
  CalendarSubscription,
  ContextPack,
  ContextPackId,
  CreateContextPackInput,
  CreatePublicSiteInput,
  CreateShareLinkInput,
  PublicSite,
  PublicSiteId,
  ShareLink,
  ShareLinkId,
  UpdateContextPackInput,
  UpdatePublicSiteInput,
} from "@inkade/core";
import type {
  CreateCalendarSubscriptionBodyInput,
  SyncCalendarSubscriptionResponse,
  UpdateCalendarSubscriptionBodyInput,
} from "@inkade/core/contracts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface UpdateCalendarSubscriptionVariables {
  readonly subscriptionId: CalendarSubId;
  readonly input: UpdateCalendarSubscriptionBodyInput;
}

export interface UpdateContextPackVariables {
  readonly packId: ContextPackId;
  readonly input: UpdateContextPackInput;
}

export interface UpdatePublicSiteVariables {
  readonly siteId: PublicSiteId;
  readonly input: UpdatePublicSiteInput;
}

export function useCreateShareLinkMutation(
  options?: InkadeMutationOptions<ShareLink, CreateShareLinkInput>,
): UseMutationResult<ShareLink, Error, CreateShareLinkInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.shareLinks.create(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.shareLinkChanged(queryClient),
    },
    options,
  );
}

export function useRevokeShareLinkMutation(
  options?: InkadeMutationOptions<ShareLink, ShareLinkId>,
): UseMutationResult<ShareLink, Error, ShareLinkId> {
  return useInkadeMutation(
    {
      mutationFn: (client, shareLinkId) => client.shareLinks.revoke(shareLinkId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.shareLinkChanged(queryClient),
    },
    options,
  );
}

export function useCreateContextPackMutation(
  options?: InkadeMutationOptions<ContextPack, CreateContextPackInput>,
): UseMutationResult<ContextPack, Error, CreateContextPackInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.contextPacks.create(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.contextPackChanged(queryClient),
    },
    options,
  );
}

export function useUpdateContextPackMutation(
  options?: InkadeMutationOptions<ContextPack, UpdateContextPackVariables>,
): UseMutationResult<ContextPack, Error, UpdateContextPackVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { packId, input }) => client.contextPacks.update(packId, input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.contextPackChanged(queryClient),
    },
    options,
  );
}

export function useDeleteContextPackMutation(
  options?: InkadeMutationOptions<void, ContextPackId>,
): UseMutationResult<void, Error, ContextPackId> {
  return useInkadeMutation(
    {
      mutationFn: (client, packId) => client.contextPacks.delete(packId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.contextPackChanged(queryClient),
    },
    options,
  );
}

export function useCreateCalendarSubscriptionMutation(
  options?: InkadeMutationOptions<SyncCalendarSubscriptionResponse, CreateCalendarSubscriptionBodyInput>,
): UseMutationResult<SyncCalendarSubscriptionResponse, Error, CreateCalendarSubscriptionBodyInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.calendar.createSubscription(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.calendarChanged(queryClient),
    },
    options,
  );
}

export function useUpdateCalendarSubscriptionMutation(
  options?: InkadeMutationOptions<CalendarSubscription, UpdateCalendarSubscriptionVariables>,
): UseMutationResult<CalendarSubscription, Error, UpdateCalendarSubscriptionVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { subscriptionId, input }) =>
        client.calendar.updateSubscription(subscriptionId, input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.calendarChanged(queryClient),
    },
    options,
  );
}

export function useDeleteCalendarSubscriptionMutation(
  options?: InkadeMutationOptions<void, CalendarSubId>,
): UseMutationResult<void, Error, CalendarSubId> {
  return useInkadeMutation(
    {
      mutationFn: (client, subscriptionId) => client.calendar.deleteSubscription(subscriptionId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.calendarChanged(queryClient),
    },
    options,
  );
}

export function useRefreshCalendarSubscriptionMutation(
  options?: InkadeMutationOptions<SyncCalendarSubscriptionResponse, CalendarSubId>,
): UseMutationResult<SyncCalendarSubscriptionResponse, Error, CalendarSubId> {
  return useInkadeMutation(
    {
      mutationFn: (client, subscriptionId) => client.calendar.refreshSubscription(subscriptionId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.calendarChanged(queryClient),
    },
    options,
  );
}

export function useCreatePublicSiteMutation(
  options?: InkadeMutationOptions<PublicSite, CreatePublicSiteInput>,
): UseMutationResult<PublicSite, Error, CreatePublicSiteInput> {
  return useInkadeMutation(
    {
      mutationFn: (client, input) => client.publicSites.create(input),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.publicSiteChanged(queryClient),
    },
    options,
  );
}

export function useUpdatePublicSiteMutation(
  options?: InkadeMutationOptions<PublicSite, UpdatePublicSiteVariables>,
): UseMutationResult<PublicSite, Error, UpdatePublicSiteVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { siteId, input }) => client.publicSites.update(siteId, input),
      onSuccessInvalidate: ({ data, queryClient }) =>
        inkadeInvalidations.publicSiteChanged(queryClient, data.slug),
    },
    options,
  );
}

export function useDeletePublicSiteMutation(
  options?: InkadeMutationOptions<void, PublicSiteId>,
): UseMutationResult<void, Error, PublicSiteId> {
  return useInkadeMutation(
    {
      mutationFn: (client, siteId) => client.publicSites.delete(siteId),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.publicSiteChanged(queryClient),
    },
    options,
  );
}
