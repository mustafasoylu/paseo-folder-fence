import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const rulePath = z
  .string()
  .max(4096)
  .regex(/^(\/|~(\/|$)|[A-Za-z]:[\\/])/, "A rule path must be absolute or start with ~/");

const schema = z
  .object({
    enabled: z.boolean().default(true),
    fenced: z
      .array(z.object({ path: rulePath, note: z.string().max(200).optional() }).strict())
      .default([]),
    allowOnly: z.array(rulePath).default([]), // when non-empty, everything outside is fenced
    blockHistoryOpens: z.boolean().default(false),
    providerRules: z
      .array(
        z
          .object({
            path: rulePath,
            providers: z.array(z.string().min(1)).min(1),
            note: z.string().max(200).optional(),
          })
          .strict(),
      )
      .default([]),
  })
  .strict(); // a typo must make the document invalid, not parse as an empty fence

export const fenceSettings = defineSettings({ id: "fence", scope: "host", version: 1, schema });

export type FenceSettings = z.output<typeof schema>;
