import { z } from "zod";
import { librarySearchSchema } from "../shell/route-search.ts";
import type { SpaceHubTab } from "./types.ts";

const spaceTabSchema = z.enum(["docs", "tasks", "projects", "collab"]);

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
