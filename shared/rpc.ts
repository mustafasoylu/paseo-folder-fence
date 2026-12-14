import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const rulePath = z.string().min(1).max(4096);

export const fenceCheck = defineRpc({
  name: "fence.check",
  input: z.object({
    path: rulePath,
    provider: z.string().min(1).max(200).optional(),
  }),
  output: z.object({
    settings: z.enum(["ready", "invalid"]),
    verdict: z.discriminatedUnion("fenced", [
      z.object({ fenced: z.literal(false) }),
      z.object({
        fenced: z.literal(true),
        reason: z.enum([
          "fenced",
          "outside-allow-only",
          "provider",
          "unresolvable",
          "invalid-settings",
        ]),
        rulePath: z.string().optional(),
        note: z.string().optional(),
        message: z.string(),
      }),
    ]),
  }),
});

export const fenceResolvePaths = defineRpc({
  name: "fence.resolve-paths",
  input: z.object({ paths: z.array(z.string().max(4096)).max(500) }),
  output: z.object({
    results: z.array(
      z.object({
        path: z.string(),
        ok: z.boolean(),
        resolved: z.string().optional(),
        problem: z.string().optional(),
      }),
    ),
  }),
});
