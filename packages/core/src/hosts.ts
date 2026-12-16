import { z } from "zod";

import { HOST_KIND_PATTERN } from "./hosts-pure.ts";

export * from "./hosts-pure.ts";

export const adeKindSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((value) => value.toLowerCase())
  .pipe(
    z
      .string()
      .regex(
        HOST_KIND_PATTERN,
        "Host identifier must start with [a-z0-9] and contain only [a-z0-9._-]",
      ),
  );
