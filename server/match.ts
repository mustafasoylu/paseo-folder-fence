import { lstat, realpath, stat } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, sep } from "node:path";
import { promisify } from "node:util";
import type { FenceSettings } from "../shared/settings";

export type FenceVerdict =
  | { fenced: false }
  | {
      fenced: true;
      reason: "fenced" | "outside-allow-only" | "unresolvable";
      rulePath?: string;
      note?: string;
      message: string;
    };

interface Resolved {
  path: string;
  segments: string[];
  /** How many leading segments exist on disk, and so carry the on-disk casing. */
  existing: number;
}

interface Root extends Resolved {
  id?: string;
}

const nativeRealpath = promisify(realpath.native);
const statLink = promisify(lstat);
const statFolder = promisify(stat);
const separators = sep === "\\" ? /[\\/]+/ : /\/+/;

// ENOTDIR is not "missing": a path through a regular file must refuse.
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export const expandHome = (path: string, home: string) =>
  path === "~" || path.startsWith("~/") ? home + path.slice(1) : path;

const split = (path: string) => path.split(separators).filter(Boolean);

function resolved(path: string, tail: string[] = []): Resolved {
  const root = parse(path).root;
  const found = split(path.slice(root.length));
  return {
    path: join(path, ...tail),
    segments: [root, ...found, ...tail],
    existing: found.length + 1,
  };
}

/** Throws when the path can't be resolved; a path that merely doesn't exist can. */
async function resolvePath(input: string, home: string): Promise<Resolved> {
  // No join() or normalize() before realpath: `..` has to apply after symlinks are followed.
  const path = expandHome(input, home);
  if (!isAbsolute(path)) throw new Error("not absolute");
  try {
    return resolved(await nativeRealpath(path));
  } catch (error) {
    if (!isMissing(error)) throw error;
  }

  const root = parse(path).root;
  const segments = split(path.slice(root.length));
  for (let length = segments.length - 1; length >= 0; length--) {
    let prefix: string;
    try {
      prefix = await nativeRealpath(root + segments.slice(0, length).join(sep));
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    const tail = segments.slice(length);
    if (tail.some((segment) => segment === "." || segment === "..")) {
      throw new Error("dot segment after a missing folder");
    }
    // realpath says "missing" for a dangling link too; only lstat tells them apart.
    try {
      await statLink(join(prefix, tail[0]));
    } catch (error) {
      if (isMissing(error)) return resolved(prefix, tail);
      throw error;
    }
    throw new Error("dangling link");
  }
  throw new Error("no existing folder");
}

/** Device and inode: equal for two spellings of one folder that realpath keeps apart. */
async function identify(path: string): Promise<string> {
  const { dev, ino } = await statFolder(path, { bigint: true });
  return `${dev}:${ino}`;
}

async function identifyAncestors({ segments, existing }: Resolved): Promise<Set<string>> {
  const [root, ...rest] = segments;
  const ids = new Set<string>();
  for (let length = existing - 1; length >= 0; length--) {
    ids.add(await identify(join(root, ...rest.slice(0, length))));
  }
  return ids;
}

async function resolveRoot(input: string, home: string): Promise<Root> {
  const root = await resolvePath(input, home);
  // A root that doesn't exist yet has no inode to compare, only its spelling.
  if (root.existing < root.segments.length) return root;
  return { ...root, id: await identify(root.path) };
}

// Upper then lower case, so that letters with several lowercase forms (σ, ς) match.
const fold = (segment: string) => segment.normalize("NFC").toUpperCase().toLowerCase();

/**
 * Whole-segment containment. `foldMissing` ignores casing for the part of the root that isn't on
 * disk yet: realpath can't correct it, and the volume may treat both spellings as one folder.
 */
function contains(root: Resolved, target: Resolved, foldMissing: boolean): boolean {
  return root.segments.every((segment, index) => {
    const other = target.segments[index];
    if (other === undefined) return false;
    if (other === segment) return true;
    return foldMissing && index >= root.existing && fold(other) === fold(segment);
  });
}

export async function matchFence(
  target: string,
  settings: FenceSettings,
  options: { home?: string } = {},
): Promise<FenceVerdict> {
  if (!settings.enabled) return { fenced: false };
  const home = options.home ?? homedir();
  const refuse = (
    reason: "fenced" | "outside-allow-only" | "unresolvable",
    text: string,
    rule: { rulePath?: string; note?: string } = {},
  ): FenceVerdict => ({ fenced: true, reason, ...rule, message: `Folder Fence: ${text}` });

  let resolvedTarget: Resolved;
  let ancestors: Set<string>;
  try {
    resolvedTarget = await resolvePath(target, home);
    ancestors = await identifyAncestors(resolvedTarget);
  } catch {
    return refuse("unresolvable", `${target} can't be resolved`);
  }
  const { path } = resolvedTarget;

  // Every rule is resolved before any is applied, so one broken rule always refuses.
  const allowOnly: Root[] = [];
  const fenced: { root: Root; rulePath: string; note?: string }[] = [];
  let rulePath = "";
  try {
    for (rulePath of settings.allowOnly) allowOnly.push(await resolveRoot(rulePath, home));
    for (const rule of settings.fenced) {
      rulePath = rule.path;
      const root = await resolveRoot(rulePath, home);
      fenced.push({ root, rulePath, ...(rule.note && { note: rule.note }) });
    }
  } catch {
    return refuse(
      "unresolvable",
      `${path} is refused because the rule path ${rulePath} can't be resolved`,
      { rulePath },
    );
  }

  const covers = (root: Root, foldMissing: boolean) =>
    contains(root, resolvedTarget, foldMissing) ||
    (root.id !== undefined && ancestors.has(root.id));

  // Folding only ever refuses more, so it applies to fenced rules and never to allowOnly.
  if (allowOnly.length && !allowOnly.some((root) => covers(root, false))) {
    return refuse("outside-allow-only", `${path} is outside every allowOnly folder`);
  }
  const hit = fenced.find(({ root }) => covers(root, true));
  if (!hit) return { fenced: false };
  const { root, ...rule } = hit;
  const note = rule.note ? ` (${rule.note})` : "";
  return refuse("fenced", `${path} is fenced by ${rule.rulePath}${note}`, rule);
}
