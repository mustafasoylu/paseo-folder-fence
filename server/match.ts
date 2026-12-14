import { lstat, realpath, stat } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, sep } from "node:path";
import { promisify } from "node:util";
import type { FenceSettings } from "../shared/settings";

export type FenceVerdict =
  | { fenced: false }
  | {
      fenced: true;
      reason: "fenced" | "outside-allow-only" | "provider" | "unresolvable";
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
  /** Identity of the deepest folder of the root that exists: the root itself, if it does. */
  id: string;
}

interface Ancestor {
  id: string;
  /** How many of the target's segments lead to this folder. */
  length: number;
}

const nativeRealpath = promisify(realpath.native);
const statLink = promisify(lstat);
const statFolder = promisify(stat);
const separators = sep === "\\" ? /[\\/]+/ : /\/+/;

// ENOTDIR is not "missing": a path through a regular file must refuse.
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** HOME first, as Paseo's own `~` expansion does. */
export const defaultHome = () => process.env.HOME || homedir();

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

const folderAt = ([root, ...rest]: string[], length: number) =>
  join(root, ...rest.slice(0, length - 1));

async function identifyAncestors({ segments, existing }: Resolved): Promise<Ancestor[]> {
  const ancestors: Ancestor[] = [];
  for (let length = existing; length > 0; length--) {
    ancestors.push({ id: await identify(folderAt(segments, length)), length });
  }
  return ancestors;
}

async function resolveRoot(input: string, home: string): Promise<Root> {
  const root = await resolvePath(input, home);
  return { ...root, id: await identify(folderAt(root.segments, root.existing)) };
}

/** The deepest existing part must be a folder: a rule on a file would match no folder. */
async function existingFolder(root: Resolved): Promise<void> {
  const deepest = await statFolder(folderAt(root.segments, root.existing));
  if (!deepest.isDirectory()) throw new Error("not a folder");
}

// Three passes so that all forms of a letter meet: σ and ς, ß and ẞ (both become "ss").
const fold = (segment: string) =>
  segment.normalize("NFC").toLowerCase().toUpperCase().toLowerCase();

const sameName = (name: string | undefined, other: string, foldCase: boolean) =>
  name !== undefined && (name === other || (foldCase && fold(name) === fold(other)));

/**
 * Whole-segment containment, by spelling or by the identity of a folder above the target.
 * `foldMissing` ignores casing for the part of the root that isn't on disk yet: realpath can't
 * correct it, and the volume may treat both spellings as one folder.
 */
function contains(
  root: Root,
  target: Resolved,
  ancestors: Ancestor[],
  foldMissing: boolean,
): boolean {
  const spelled = root.segments.every((segment, index) =>
    sameName(target.segments[index], segment, foldMissing && index >= root.existing),
  );
  if (spelled) return true;
  const missing = root.segments.slice(root.existing);
  return ancestors.some(
    ({ id, length }) =>
      id === root.id &&
      missing.every((segment, index) =>
        sameName(target.segments[length + index], segment, foldMissing),
      ),
  );
}

export async function matchFence(
  target: string,
  settings: FenceSettings,
  options: { home?: string } = {},
): Promise<FenceVerdict> {
  if (!settings.enabled) return { fenced: false };
  const home = options.home ?? defaultHome();
  const refuse = (
    reason: "fenced" | "outside-allow-only" | "unresolvable",
    text: string,
    rule: { rulePath?: string; note?: string } = {},
  ): FenceVerdict => ({ fenced: true, reason, ...rule, message: `Folder Fence: ${text}` });

  let resolvedTarget: Resolved;
  let ancestors: Ancestor[];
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
    for (rulePath of settings.allowOnly) {
      const root = await resolveRoot(rulePath, home);
      await existingFolder(root);
      allowOnly.push(root);
    }
    for (const rule of settings.fenced) {
      rulePath = rule.path;
      const root = await resolveRoot(rulePath, home);
      await existingFolder(root);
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
    contains(root, resolvedTarget, ancestors, foldMissing);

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

export async function matchProvider(
  target: string,
  provider: string | undefined,
  settings: FenceSettings,
  options: { home?: string } = {},
): Promise<FenceVerdict> {
  if (!settings.enabled || settings.providerRules.length === 0) return { fenced: false };
  const home = options.home ?? defaultHome();
  const refuse = (
    reason: "provider" | "unresolvable",
    text: string,
    rule: { rulePath?: string; note?: string } = {},
  ): FenceVerdict => ({ fenced: true, reason, ...rule, message: `Folder Fence: ${text}` });

  let resolvedTarget: Resolved;
  let ancestors: Ancestor[];
  try {
    resolvedTarget = await resolvePath(target, home);
    ancestors = await identifyAncestors(resolvedTarget);
  } catch {
    return refuse("unresolvable", `${target} can't be resolved`);
  }
  const { path } = resolvedTarget;

  // Every rule is resolved before any is applied, so one broken rule always refuses.
  const rules: { root: Root; rulePath: string; providers: string[]; note?: string }[] = [];
  let rulePath = "";
  try {
    for (const rule of settings.providerRules) {
      rulePath = rule.path;
      const root = await resolveRoot(rulePath, home);
      // A rule on a file would match no folder and silently allow everything, so it refuses.
      await existingFolder(root);
      rules.push({
        root,
        rulePath,
        providers: rule.providers,
        ...(rule.note && { note: rule.note }),
      });
    }
  } catch {
    return refuse(
      "unresolvable",
      `${path} is refused because the rule path ${rulePath} can't be resolved`,
      { rulePath },
    );
  }

  // Every covering rule applies, so the provider has to be listed in all of them. Without a
  // provider only the rule roots are checked, as the screen may ask before it knows one.
  if (provider === undefined) return { fenced: false };
  const hit = rules.find(
    ({ root, providers }) =>
      contains(root, resolvedTarget, ancestors, true) && !providers.includes(provider),
  );
  if (!hit) return { fenced: false };
  const note = hit.note ? ` (${hit.note})` : "";
  return refuse(
    "provider",
    `${provider} may not run in ${path}; ${hit.rulePath} allows only ${hit.providers.join(", ")}${note}`,
    { rulePath: hit.rulePath, ...(hit.note && { note: hit.note }) },
  );
}

export type RulePathDescription =
  | { ok: true; resolved: string }
  | { ok: false; problem: string };

/** A short reason for the settings screen; resolution errors are internal text. */
function describeProblem(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOTDIR") return "goes through a file";
  if (code === "ELOOP") return "is a link loop";
  if (code === "EACCES" || code === "EPERM") return "can't be read";
  const message = error instanceof Error ? error.message : "";
  if (message === "not absolute") return "isn't an absolute path or ~/…";
  if (message === "not a folder") return "isn't a folder";
  if (message === "dangling link") return "is a dangling link";
  if (message === "dot segment after a missing folder") {
    return "contains . or .. after a folder that doesn't exist";
  }
  return "can't be read";
}

/**
 * Resolves a path the way a rule root is resolved, as a value the settings screen can show.
 * Never throws: an unusable path is an answer, not a failure.
 */
export async function describeRulePath(
  path: string,
  options: { home?: string } = {},
): Promise<RulePathDescription> {
  const home = options.home ?? defaultHome();
  if (!isAbsolute(expandHome(path, home))) {
    return { ok: false, problem: "isn't an absolute path or ~/…" };
  }
  try {
    const root = await resolveRoot(path, home);
    await existingFolder(root);
    return { ok: true, resolved: root.path };
  } catch (error) {
    return { ok: false, problem: describeProblem(error) };
  }
}
