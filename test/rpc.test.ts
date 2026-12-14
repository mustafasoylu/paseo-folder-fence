import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginSettingsState } from "@getpaseo/plugin/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFenceRpc } from "../server/rpc";
import { fenceCheck, fenceResolvePaths } from "../shared/rpc";
import { fenceSettings } from "../shared/settings";

type State = PluginSettingsState<typeof fenceSettings.schema>;

const ready = (input: object = {}): State => ({
  status: "ready",
  revision: "1",
  values: fenceSettings.schema.parse(input),
});
const invalid: State = { status: "invalid", revision: "1", error: "broken" };

let root: string;
let open: string;
let fenced: string;
let state: State;

const rpc = () => createFenceRpc({ readSettings: async () => state, home: root });

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "ff-rpc-")));
  open = join(root, "open");
  fenced = join(root, "fenced");
  await mkdir(join(fenced, "child"), { recursive: true });
  await mkdir(join(open, "child"), { recursive: true });
  await writeFile(join(open, "file"), "");
  // link/.. collapses in text to fenced/, but resolves to open/ on the file system.
  await symlink(join(open, "child"), join(fenced, "link"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  state = ready();
});

const invalidCheck = {
  settings: "invalid",
  verdict: {
    fenced: true,
    reason: "invalid-settings",
    message: "Folder Fence: settings are invalid",
  },
};

describe("fence.check", () => {
  it("allows an open folder", async () => {
    state = ready({ fenced: [{ path: fenced }] });
    expect(await rpc().check({ path: open })).toEqual({
      settings: "ready",
      verdict: { fenced: false },
    });
  });

  it("refuses a fenced folder with the rule text", async () => {
    state = ready({ fenced: [{ path: fenced, note: "client code" }] });
    expect(await rpc().check({ path: join(fenced, "child") })).toEqual({
      settings: "ready",
      verdict: {
        fenced: true,
        reason: "fenced",
        rulePath: fenced,
        note: "client code",
        message: `Folder Fence: ${join(fenced, "child")} is fenced by ${fenced} (client code)`,
      },
    });
  });

  it("refuses an unlisted provider and allows a listed one", async () => {
    state = ready({ providerRules: [{ path: fenced, providers: ["claude"] }] });
    expect(await rpc().check({ path: fenced, provider: "codex" })).toEqual({
      settings: "ready",
      verdict: {
        fenced: true,
        reason: "provider",
        rulePath: fenced,
        message: `Folder Fence: codex may not run in ${fenced}; ${fenced} allows only claude`,
      },
    });
    state = ready({ providerRules: [{ path: fenced, providers: ["codex"] }] });
    expect(await rpc().check({ path: fenced, provider: "codex" })).toEqual({
      settings: "ready",
      verdict: { fenced: false },
    });
  });

  it("allows a covering provider rule when no provider is given", async () => {
    state = ready({ providerRules: [{ path: fenced, providers: ["claude"] }] });
    expect(await rpc().check({ path: fenced })).toEqual({
      settings: "ready",
      verdict: { fenced: false },
    });
  });

  it("refuses a provider rule on a file when no provider is given", async () => {
    const file = join(open, "file");
    state = ready({ providerRules: [{ path: file, providers: ["claude"] }] });
    expect(await rpc().check({ path: open })).toEqual({
      settings: "ready",
      verdict: {
        fenced: true,
        reason: "unresolvable",
        rulePath: file,
        message: `Folder Fence: ${open} is refused because the rule path ${file} can't be resolved`,
      },
    });
  });

  it("returns invalid settings without checking paths", async () => {
    state = invalid;
    expect(await rpc().check({ path: open, provider: "codex" })).toEqual(invalidCheck);
    const broken = createFenceRpc({
      readSettings: () => Promise.reject(new Error("no file")),
      home: root,
    });
    expect(await broken.check({ path: "relative" })).toEqual(invalidCheck);
  });

  it("checks the lexical form of the folder", async () => {
    state = ready({ fenced: [{ path: fenced }] });
    expect(await rpc().check({ path: `${fenced}/link/..` })).toMatchObject({
      settings: "ready",
      verdict: { fenced: true, reason: "fenced", rulePath: fenced },
    });
  });
});

describe("fence.resolvePaths", () => {
  const paths = async (...list: string[]) => (await rpc().resolvePaths({ paths: list })).results;

  it("resolves an existing folder", async () => {
    expect(await paths(open)).toEqual([{ path: open, ok: true, resolved: open }]);
  });

  it("resolves a missing tail below an existing folder", async () => {
    const path = join(open, "new", "deeper");
    expect(await paths(path)).toEqual([{ path, ok: true, resolved: path }]);
  });

  it("expands a leading ~/", async () => {
    expect(await paths("~/made")).toEqual([{ path: "~/made", ok: true, resolved: join(root, "made") }]);
  });

  it("reports a relative path", async () => {
    expect(await paths("relative")).toEqual([
      { path: "relative", ok: false, problem: "isn't an absolute path or ~/…" },
    ]);
  });

  it("reports a path through a file", async () => {
    const path = join(open, "file", "x");
    expect(await paths(path)).toEqual([{ path, ok: false, problem: "goes through a file" }]);
  });

  it("reports a file root", async () => {
    const path = join(open, "file");
    expect(await paths(path)).toEqual([{ path, ok: false, problem: "isn't a folder" }]);
  });
});

describe("RPC contracts", () => {
  it("names both RPCs", () => {
    expect(fenceCheck.name).toBe("fence.check");
    expect(fenceResolvePaths.name).toBe("fence.resolve-paths");
  });

  it("parses sample inputs and outputs", () => {
    expect(fenceCheck.input.parse({ path: "/a" })).toEqual({ path: "/a" });
    expect(fenceCheck.input.parse({ path: "/a", provider: "codex" })).toEqual({
      path: "/a",
      provider: "codex",
    });
    expect(
      fenceCheck.output.parse({ settings: "ready", verdict: { fenced: false } }),
    ).toBeTruthy();
    expect(
      fenceCheck.output.parse({
        settings: "invalid",
        verdict: { fenced: true, reason: "invalid-settings", message: "m" },
      }),
    ).toBeTruthy();
    expect(fenceResolvePaths.input.parse({ paths: ["/a"] })).toEqual({ paths: ["/a"] });
    expect(
      fenceResolvePaths.output.parse({
        results: [
          { path: "/a", ok: true, resolved: "/a" },
          { path: "b", ok: false, problem: "p" },
        ],
      }),
    ).toBeTruthy();
  });

  it("rejects a path that is too long", () => {
    expect(fenceCheck.input.safeParse({ path: "a".repeat(4097) }).success).toBe(false);
    expect(fenceResolvePaths.input.safeParse({ paths: ["a".repeat(4097)] }).success).toBe(false);
  });
});
