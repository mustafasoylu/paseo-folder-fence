import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchFence, matchProvider } from "../server/match";
import { fenceSettings } from "../shared/settings";

const settings = (input: object = {}) => fenceSettings.schema.parse(input);
const fence = (...paths: string[]) => settings({ fenced: paths.map((path) => ({ path })) });
const makeTemp = async () => realpath(await mkdtemp(join(tmpdir(), "ff-match-")));

const fencedBy = (rulePath: string) => ({ fenced: true, reason: "fenced", rulePath });
const outside = { fenced: true, reason: "outside-allow-only" };
const unresolvable = { fenced: true, reason: "unresolvable" };
const allowed = { fenced: false };

let root: string;
const at = (path: string) => `${root}/${path}`; // join() would collapse `..`

beforeAll(async () => {
  root = await makeTemp();
  for (const dir of ["fenced/child", "open/inner", "a", "ab", "locked/child"]) {
    await mkdir(at(dir), { recursive: true });
  }
  await writeFile(at("open/file"), "");
  await symlink(at("fenced"), at("to-fenced"));
  await symlink(at("fenced/child"), at("open/to-child"));
  await symlink(at("nowhere"), at("open/dangling"));
  await symlink(at("loop-b"), at("loop-a"));
  await symlink(at("loop-a"), at("loop-b"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("matchFence", () => {
  it("allows everything with an empty fence", async () => {
    expect(await matchFence(at("fenced"), settings())).toEqual(allowed);
  });

  it("fences a rule root and what is under it, by whole segments", async () => {
    expect(await matchFence(at("a"), fence(at("a")))).toMatchObject(fencedBy(at("a")));
    expect(await matchFence(at("a/new"), fence(at("a")))).toMatchObject(fencedBy(at("a")));
    expect(await matchFence(at("ab"), fence(at("a")))).toEqual(allowed);
  });

  it("ignores trailing slashes", async () => {
    expect(await matchFence(at("a"), fence(at("a/")))).toMatchObject({ fenced: true });
    expect(await matchFence(at("a/"), fence(at("a")))).toMatchObject({ fenced: true });
    expect(await matchFence(at("new//"), fence(at("new")))).toMatchObject({ fenced: true });
  });

  it("reports the first rule that contains the target, with its note", async () => {
    const rules = settings({
      fenced: [
        { path: at("open") },
        { path: at("fenced"), note: "client code" },
        { path: at("fenced/child") },
      ],
    });
    expect(await matchFence(at("fenced/child"), rules)).toEqual({
      fenced: true,
      reason: "fenced",
      rulePath: at("fenced"),
      note: "client code",
      message: `Folder Fence: ${at("fenced/child")} is fenced by ${at("fenced")} (client code)`,
    });
  });

  it("names the resolved target in the message", async () => {
    expect(await matchFence(at("to-fenced/child"), fence(at("fenced")))).toMatchObject({
      message: `Folder Fence: ${at("fenced/child")} is fenced by ${at("fenced")}`,
    });
  });

  it("expands ~/ in rules and targets with the given home", async () => {
    const options = { home: root };
    expect(await matchFence(at("fenced"), fence("~/fenced"), options)).toMatchObject(
      fencedBy("~/fenced"),
    );
    expect(await matchFence("~/fenced/child", fence(at("fenced")), options)).toMatchObject({
      fenced: true,
    });
    expect(await matchFence("~/open", fence("~/fenced"), options)).toEqual(allowed);
  });

  it("expands a bare ~ to the home folder", async () => {
    const options = { home: at("fenced") };
    expect(await matchFence("~", settings(), options)).toEqual(allowed);
    expect(await matchFence("~", fence(at("fenced")), options)).toMatchObject({ reason: "fenced" });
    expect(await matchFence(at("fenced/child"), fence("~"), options)).toMatchObject(fencedBy("~"));
    expect(await matchFence(at("open"), fence("~"), options)).toEqual(allowed);
  });

  it("follows a symlinked rule root and a symlinked target", async () => {
    expect(await matchFence(at("fenced"), fence(at("to-fenced")))).toMatchObject({ fenced: true });
    expect(await matchFence(at("to-fenced"), fence(at("fenced")))).toMatchObject({ fenced: true });
    expect(await matchFence(at("to-fenced/new"), fence(at("fenced")))).toMatchObject({
      fenced: true,
    });
  });

  it("applies .. after following symlinks", async () => {
    // open/to-child/.. is fenced/, not open/
    expect(await matchFence(at("open/to-child/.."), fence(at("fenced")))).toMatchObject(
      fencedBy(at("fenced")),
    );
  });

  it("checks a destination that doesn't exist yet", async () => {
    expect(await matchFence(at("fenced/x/y"), fence(at("fenced")))).toMatchObject({ fenced: true });
    expect(await matchFence(at("open/x/y"), fence(at("fenced")))).toEqual(allowed);
  });

  // macOS resolves `file/` to the file itself, so nothing goes through it.
  it("treats a file with a trailing slash as the file", async () => {
    const rule = at("open");
    const rules = fence(rule);
    const file = await matchFence(at("open/file"), rules);
    const withSlash = await matchFence(at("open/file/"), rules);
    expect(withSlash).toEqual(file);
    expect(withSlash).toEqual({
      ...fencedBy(rule),
      message: `Folder Fence: ${at("open/file")} is fenced by ${rule}`,
    });
  });

  it.each(["open/file/y", "open/file/y/z"])(
    "refuses a target that goes through a regular file: %s",
    async (path) => {
      expect(await matchFence(at(path), settings())).toMatchObject(unresolvable);
    },
  );

  it("refuses everything when a fenced rule is a regular file", async () => {
    const rule = at("open/file");
    expect(await matchFence(at("a"), fence(rule))).toEqual({
      ...unresolvable,
      rulePath: rule,
      message: `Folder Fence: ${at("a")} is refused because the rule path ${rule} can't be resolved`,
    });
  });

  it("refuses everything when an allowOnly rule is a regular file", async () => {
    const rule = at("open/file");
    for (const target of [at("open"), at("a")]) {
      expect(await matchFence(target, settings({ allowOnly: [rule] }))).toEqual({
        ...unresolvable,
        rulePath: rule,
        message: `Folder Fence: ${target} is refused because the rule path ${rule} can't be resolved`,
      });
    }
  });

  it("refuses everything when a rule goes through a regular file", async () => {
    const rule = at("open/file/y");
    for (const rules of [fence(rule), settings({ allowOnly: [root, rule] })]) {
      expect(await matchFence(at("a"), rules)).toMatchObject({ ...unresolvable, rulePath: rule });
    }
  });

  it("fences under a rule root that doesn't exist yet", async () => {
    expect(await matchFence(at("later/x"), fence(at("later")))).toMatchObject({ fenced: true });
    expect(await matchFence(at("open"), fence(at("later")))).toEqual(allowed);
  });

  it.each(["open/new/../../fenced", "open/new/./x", "open/new/.."])(
    "refuses dot segments in a missing tail: %s",
    async (path) => {
      expect(await matchFence(at(path), settings())).toMatchObject(unresolvable);
    },
  );

  it.each(["loop-a", "loop-a/x", "open/dangling", "open/dangling/x"])(
    "refuses a target it can't resolve: %s",
    async (path) => {
      expect(await matchFence(at(path), settings())).toEqual({
        ...unresolvable,
        message: `Folder Fence: ${at(path)} can't be resolved`,
      });
    },
  );

  it("refuses a relative target", async () => {
    expect(await matchFence("open", settings())).toMatchObject(unresolvable);
    expect(await matchFence("", settings())).toMatchObject(unresolvable);
  });

  it("refuses a target behind a permission error", async () => {
    await chmod(at("locked"), 0o000);
    try {
      expect(await matchFence(at("locked/child"), settings())).toMatchObject(unresolvable);
      expect(await matchFence(at("locked/new"), settings())).toMatchObject(unresolvable);
    } finally {
      await chmod(at("locked"), 0o755);
    }
  });

  it.each(["loop-a", "open/dangling"])(
    "refuses everything when a rule path can't be resolved: %s",
    async (path) => {
      const rule = at(path);
      for (const rules of [fence(at("fenced"), rule), settings({ allowOnly: [root, rule] })]) {
        expect(await matchFence(at("open"), rules)).toEqual({
          ...unresolvable,
          rulePath: rule,
          message: `Folder Fence: ${at("open")} is refused because the rule path ${rule} can't be resolved`,
        });
      }
    },
  );

  it("fences everything outside the allowOnly roots", async () => {
    const rules = settings({ allowOnly: [at("open"), at("a")] });
    expect(await matchFence(at("open/inner"), rules)).toEqual(allowed);
    expect(await matchFence(at("a"), rules)).toEqual(allowed);
    expect(await matchFence(at("ab"), rules)).toEqual({
      ...outside,
      message: `Folder Fence: ${at("ab")} is outside every allowOnly folder`,
    });
    expect(await matchFence(at("open/to-child"), rules)).toMatchObject(outside);
  });

  it("applies fenced rules inside an allowOnly root", async () => {
    const rules = settings({ allowOnly: [root], fenced: [{ path: at("fenced") }] });
    expect(await matchFence(at("fenced/child"), rules)).toMatchObject(fencedBy(at("fenced")));
    expect(await matchFence(at("open"), rules)).toEqual(allowed);
  });

  it("allows everything when disabled", async () => {
    const rules = settings({ enabled: false, fenced: [{ path: root }], allowOnly: [at("a")] });
    expect(await matchFence(at("open"), rules)).toEqual(allowed);
    expect(await matchFence("relative", rules)).toEqual(allowed);
  });

  it("still fences a rule root that doesn't exist yet by its spelled path", async () => {
    expect(await matchFence(at("unmade/x"), fence(at("unmade")))).toMatchObject(
      fencedBy(at("unmade")),
    );
  });

  // /System/Volumes/Data/<path> is the same folder as <path>, and realpath keeps the prefix.
  describe.runIf(process.platform === "darwin")("through the data volume prefix", () => {
    const aliased = (path: string) => `/System/Volumes/Data${at(path)}`;

    it.each(["fenced", "fenced/child", "fenced/missing"])("fences %s", async (path) => {
      expect(await matchFence(aliased(path), fence(at("fenced")))).toMatchObject(
        fencedBy(at("fenced")),
      );
    });

    it.each(["open", "open/inner", "open/missing"])("allows %s under allowOnly", async (path) => {
      expect(await matchFence(aliased(path), settings({ allowOnly: [at("open")] }))).toEqual(
        allowed,
      );
    });

    it("fences a missing root written with the prefix against the plain target", async () => {
      const rule = aliased("a/missing");
      expect(await matchFence(at("a/missing/x"), fence(rule))).toMatchObject(fencedBy(rule));
      expect(await matchFence(at("a/MISSING"), fence(rule))).toMatchObject(fencedBy(rule));
      expect(await matchFence(at("a/missingx"), fence(rule))).toEqual(allowed);
      expect(await matchFence(at("ab/missing"), fence(rule))).toEqual(allowed);
    });

    it("fences a missing root written plainly against the prefixed target", async () => {
      expect(await matchFence(aliased("a/new/deeper/x"), fence(at("a/new/deeper")))).toMatchObject(
        fencedBy(at("a/new/deeper")),
      );
      expect(await matchFence(aliased("a/new"), fence(at("a/new/deeper")))).toEqual(allowed);
    });

    it("matches a missing allowOnly root by exact names only", async () => {
      const rules = settings({ allowOnly: [at("a/missing")] });
      expect(await matchFence(aliased("a/missing/x"), rules)).toEqual(allowed);
      expect(await matchFence(aliased("a/MISSING/x"), rules)).toMatchObject(outside);
    });

    it("keeps what is outside the folder apart", async () => {
      expect(await matchFence(aliased("ab"), fence(at("a")))).toEqual(allowed);
      expect(await matchFence(aliased("ab"), settings({ allowOnly: [at("a")] }))).toMatchObject(
        outside,
      );
    });
  });

  // The default macOS temp volume is case-insensitive; the expectations follow the volume.
  it("matches another casing only where it names the same folder", async () => {
    const same = existsSync(at("FENCED"));
    expect((await matchFence(at("FENCED/Child"), fence(at("fenced")))).fenced).toBe(same);
    expect((await matchFence(at("fenced/child"), fence(at("Fenced")))).fenced).toBe(same);
    expect((await matchFence(at("OPEN"), settings({ allowOnly: [at("open")] }))).fenced).toBe(!same);
  });

  it("folds every form of a letter in a rule root that doesn't exist yet", async () => {
    expect(await matchFence(at("\u03c2/topic"), fence(at("\u03a3")))).toMatchObject({
      reason: "fenced",
    });
  });

  it.each([
    ["\u1e9e", "\u00df"],
    ["\u00df", "\u1e9e"],
  ])("matches sharp s in a missing rule root: %s and %s", async (rule, target) => {
    expect(await matchFence(at(`${target}/topic`), fence(at(rule)))).toMatchObject({
      reason: "fenced",
    });
  });

  it("doesn't let casing or normalisation slip past a rule root that doesn't exist yet", async () => {
    expect(await matchFence(at("LATER/x"), fence(at("later")))).toMatchObject({ fenced: true });
    // precomposed é in the rule, e + combining accent in the target
    expect(await matchFence(at("cafe\u0301"), fence(at("caf\u00e9")))).toMatchObject({
      fenced: true,
    });
    expect(await matchFence(at("LATER"), settings({ allowOnly: [at("later")] }))).toMatchObject(
      outside,
    );
  });
});

describe("matchProvider", () => {
  const providerRules = (rules: { path: string; providers: string[]; note?: string }[]) =>
    settings({ providerRules: rules });
  const providerRefused = (
    target: string,
    provider: string,
    rulePath: string,
    providers: string[],
  ) => ({
    fenced: true,
    reason: "provider",
    rulePath,
    message: `Folder Fence: ${provider} may not run in ${target}; ${rulePath} allows only ${providers.join(", ")}`,
  });

  it("refuses every provider when a rule points to a regular file", async () => {
    const rules = providerRules([{ path: at("open/file"), providers: ["claude"] }]);
    for (const target of [at("open"), at("a")]) {
      expect(await matchProvider(target, "claude", rules)).toMatchObject({
        ...unresolvable,
        rulePath: at("open/file"),
      });
    }
  });

  it("allows a listed provider", async () => {
    const rules = providerRules([{ path: at("fenced"), providers: ["codex", "claude"] }]);
    expect(await matchProvider(at("fenced/child"), "codex", rules)).toEqual(allowed);
    expect(await matchProvider(at("fenced/child"), "claude", rules)).toEqual(allowed);
  });

  it("refuses an unlisted provider with the rule text and its note", async () => {
    const rules = providerRules([
      { path: at("fenced"), providers: ["codex", "claude"], note: "client code" },
    ]);
    expect(await matchProvider(at("fenced/child"), "gpt", rules)).toEqual({
      fenced: true,
      reason: "provider",
      rulePath: at("fenced"),
      note: "client code",
      message: `Folder Fence: gpt may not run in ${at("fenced/child")}; ${at("fenced")} allows only codex, claude (client code)`,
    });
  });

  it("compares provider IDs exactly", async () => {
    const rules = providerRules([{ path: at("fenced"), providers: ["Codex"] }]);
    expect(await matchProvider(at("fenced"), "codex", rules)).toMatchObject({
      reason: "provider",
    });
    expect(await matchProvider(at("fenced"), "Codex", rules)).toEqual(allowed);
  });

  it("intersects nested rules", async () => {
    const rules = providerRules([
      { path: at("fenced"), providers: ["a", "b"] },
      { path: at("fenced/child"), providers: ["b"] },
    ]);
    expect(await matchProvider(at("fenced/child"), "a", rules)).toEqual(
      providerRefused(at("fenced/child"), "a", at("fenced/child"), ["b"]),
    );
    expect(await matchProvider(at("fenced/child"), "b", rules)).toEqual(allowed);
    expect(await matchProvider(at("fenced/x"), "a", rules)).toEqual(allowed);
  });

  it("allows a target outside every rule", async () => {
    const rules = providerRules([{ path: at("fenced"), providers: ["codex"] }]);
    expect(await matchProvider(at("open"), "gpt", rules)).toEqual(allowed);
    expect(await matchProvider(at("ab"), "gpt", rules)).toEqual(allowed);
  });

  it("refuses a symlinked target that lands in a rule folder", async () => {
    const rules = providerRules([{ path: at("fenced"), providers: ["codex"] }]);
    expect(await matchProvider(at("to-fenced"), "gpt", rules)).toMatchObject({
      reason: "provider",
      rulePath: at("fenced"),
      message: `Folder Fence: gpt may not run in ${at("fenced")}; ${at("fenced")} allows only codex`,
    });
    expect(await matchProvider(at("open/to-child"), "gpt", rules)).toMatchObject({
      reason: "provider",
    });
  });

  it("refuses when a rule path can't be resolved", async () => {
    const rule = at("loop-a");
    const rules = providerRules([
      { path: at("fenced"), providers: ["codex"] },
      { path: rule, providers: ["codex"] },
    ]);
    expect(await matchProvider(at("open"), "codex", rules)).toEqual({
      fenced: true,
      reason: "unresolvable",
      rulePath: rule,
      message: `Folder Fence: ${at("open")} is refused because the rule path ${rule} can't be resolved`,
    });
  });

  it("refuses a target it can't resolve", async () => {
    const rules = providerRules([{ path: at("fenced"), providers: ["codex"] }]);
    expect(await matchProvider(at("loop-a"), "codex", rules)).toEqual({
      fenced: true,
      reason: "unresolvable",
      message: `Folder Fence: ${at("loop-a")} can't be resolved`,
    });
  });

  it("allows everything with no provider rules or when disabled", async () => {
    expect(await matchProvider(at("fenced"), "gpt", settings())).toEqual(allowed);
    const rules = settings({
      enabled: false,
      providerRules: [{ path: at("fenced"), providers: ["codex"] }],
    });
    expect(await matchProvider(at("fenced"), "gpt", rules)).toEqual(allowed);
    expect(await matchProvider("relative", "gpt", rules)).toEqual(allowed);
  });
});

describe.runIf(process.platform === "darwin")("matchFence on a case-sensitive volume", () => {
  let temp: string;
  let volume: string;
  let attached = false;

  beforeAll(async () => {
    temp = await makeTemp();
    volume = join(temp, "volume");
    await mkdir(volume);
    const image = join(temp, "image.dmg");
    const hdiutil = (...args: string[]) => execFileSync("hdiutil", args, { stdio: "pipe" });
    hdiutil("create", "-size", "20m", "-fs", "Case-sensitive APFS", "-volname", "ffcs", image);
    hdiutil("attach", "-nobrowse", "-mountpoint", volume, image);
    attached = true;
    await mkdir(join(volume, "Fenced"));
    await mkdir(join(volume, "Open"));
    await mkdir(join(volume, "open"));
  }, 60_000);

  afterAll(async () => {
    if (attached) execFileSync("hdiutil", ["detach", volume, "-force"], { stdio: "pipe" });
    await rm(temp, { recursive: true, force: true });
  }, 60_000);

  it("fences only the exact casing", async () => {
    const rules = fence(join(volume, "Fenced"));
    expect(await matchFence(join(volume, "Fenced/x"), rules)).toMatchObject({ fenced: true });
    expect(await matchFence(join(volume, "fenced/x"), rules)).toEqual(allowed);
  });

  it("doesn't let another casing into an allowOnly root", async () => {
    const rules = settings({ allowOnly: [join(volume, "Open")] });
    expect(await matchFence(join(volume, "Open"), rules)).toEqual(allowed);
    expect(await matchFence(join(volume, "open"), rules)).toMatchObject(outside);
    expect(await matchFence(join(volume, "OPEN"), rules)).toMatchObject(outside);
  });
});
