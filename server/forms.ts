import { resolve } from "node:path";
import type { FenceVerdict } from "./match";
import { expandHome } from "./match";

/**
 * Paseo may keep the lexical form (`link/..` collapsed as text), so both that and the requested
 * form must pass. Returns the first refusal; allows when neither form is fenced.
 */
export async function matchFolderForms(
  path: string,
  home: string,
  match: (form: string) => Promise<FenceVerdict>,
): Promise<FenceVerdict> {
  for (const form of new Set([path, resolve(expandHome(path, home))])) {
    const verdict = await match(form);
    if (verdict.fenced) return verdict;
  }
  return { fenced: false };
}
