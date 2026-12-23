import { SPACE_HUB_TABS, type SpaceHubTab } from "@inkade/core";
import { z } from "zod";
import { librarySearchSchema } from "../shell/route-search.ts";

const spaceTabSchema = z.enum(SPACE_HUB_TABS.values);

/** Search schema for `/spaces/$spaceId`, adding optional `tab`. */
export const spaceSearchSchema = librarySearchSchema.extend({
  tab: z
    .unknown()
    .transform((val): SpaceHubTab | undefined => {
      if (typeof val !== "string") return undefined;
      const parsed = spaceTabSchema.safeParse(val);
      return parsed.success ? parsed.data : undefined;
    })
    .optional(),
});

export type SpaceSearchParams = z.infer<typeof spaceSearchSchema>;
