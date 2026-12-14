import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginHookRequests,
  PluginNotificationSendInput,
  PluginNotificationSendResult,
  PluginServerContext,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.server";
import { createFenceHooks, type FenceHookDeps } from "../server/hooks";
import { matchFence } from "../server/match";
import { fenceSettings } from "../shared/settings";

// Lets a test make homedir() differ from HOME, as it can on Windows.
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, homedir: vi.fn(os.homedir) };
});

type State = PluginSettingsState<typeof fenceSettings.schema>;
type HookName = keyof PluginHookRequests;

const ready = (input: object = {}): State => ({
  status: "ready",
  revision: "1",
  values: fenceSettings.schema.parse(input),
});
const invalid: State = { status: "invalid", revision: "1", error: "broken" };

const requests = {
  "workspace.create.before": (path: string) =>
    ({
      source: { kind: "directory", path },
    }) satisfies PluginHookRequests["workspace.create.before"],
  "worktree.create.before": (path: string, extra: { repoRoot?: string; source?: string } = {}) =>
    ({
      kind: "branch-off",
      baseRef: "main",
      branch: "topic",
      slug: "topic",
      repoRoot: extra.repoRoot ?? open,
      sourceCheckout: extra.source ?? open,
      path,
    }) satisfies PluginHookRequests["worktree.create.before"],
  "agent.create.before": (cwd: string, provider = "codex") =>
    ({
      config: { provider, cwd },
      workspaceId: null,
    }) satisfies PluginHookRequests["agent.create.before"],
  "agent.open.before": (
    cwd: string,
    purpose: "interactive" | "history" = "interactive",
    provider = "codex",
  ) =>
    ({
      agentId: "agent-1",
      workspaceId: null,
      provider,
      cwd,
      reason: "resume",
      purpose,
      title: null,
      background: false,
      labels: {},
      metadata: {},
      capabilities: {
        tools: false,
        disabledTools: [],
        appendSystemPrompt: false,
        mcpServers: false,
      },
      tools: [],
      env: {},
      mcpServers: {},
    }) satisfies PluginHookRequests["agent.open.before"],
  "terminal.create.before": (cwd: string) =>
    ({
      workspaceId: "workspace-1",
      cwd,
      source: "client",
      name: null,
      command: null,
      args: [],
      input: null,
      env: {},
    }) satisfies PluginHookRequests["terminal.create.before"],
  "command.run.before": (cwd: string, purpose: "setup" | "teardown" = "setup") =>
    ({
      workspaceId: null,
      cwd,
      purpose,
      command: "true",
      env: {},
    }) satisfies PluginHookRequests["command.run.before"],
};
const names = Object.keys(requests) as HookName[];

let root: string;
let open: string;
let fenced: string;
let state: State;
let logs: string[];
const notify = vi.fn<(input: PluginNotificationSendInput) => Promise<PluginNotificationSendResult>>();

const deps = (): FenceHookDeps => ({
  readSettings: async () => state,
  notify,
  log: (line) => logs.push(line),
  home: root,
});
const hooks = () => createFenceHooks(deps());

/** Runs one hook against a folder, with the folder in the field that hook checks. */
function run(name: HookName, folder: string, fenceHooks = hooks()): Promise<void> {
  const handler = fenceHooks[name] as (payload: { request: unknown }) => Promise<void>;
  return handler({ request: requests[name](folder) });
}

const fencedMessage = () => `Folder Fence: ${fenced} is fenced by ${fenced}`;
const invalidMessage = "Folder Fence: settings are invalid";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "ff-hooks-")));
  open = join(root, "open");
  fenced = join(root, "fenced");
  await mkdir(open);
  await mkdir(fenced);
  await mkdir(join(open, "child"));
  await symlink(join(open, "child"), join(fenced, "link"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  state = ready({ fenced: [{ path: fenced }] });
  logs = [];
  notify.mockReset();
  notify.mockResolvedValue({ status: "sent", notificationId: "n-1" });
});

describe.each(names)("%s", (name) => {
  it("refuses a fenced folder with the rule text", async () => {
    await expect(run(name, fenced)).rejects.toThrow(new Error(fencedMessage()));
  });

  it("leaves the request unchanged in an open folder", async () => {
    await expect(run(name, open)).resolves.toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it("refuses when the settings are invalid", async () => {
    state = invalid;
    await expect(run(name, open)).rejects.toThrow(new Error(invalidMessage));
  });

  it("refuses when the settings can't be read", async () => {
    const broken = createFenceHooks({
      ...deps(),
      readSettings: () => Promise.reject(new Error("no file")),
    });
    await expect(run(name, open, broken)).rejects.toThrow(new Error(invalidMessage));
  });

  it("allows everything when disabled", async () => {
    state = ready({ enabled: false, fenced: [{ path: fenced }] });
    await expect(run(name, fenced)).resolves.toBeUndefined();
  });
});

it("expands ~ with HOME before homedir(), as Paseo does", async () => {
  const original = process.env.HOME;
  process.env.HOME = root;
  vi.mocked(homedir).mockReturnValue(open);
  try {
    const noHome = createFenceHooks({ ...deps(), home: undefined });
    await expect(run("terminal.create.before", "~/fenced/x", noHome)).rejects.toThrow(
      "is fenced by",
    );
    const rules = fenceSettings.schema.parse({ fenced: [{ path: "~/fenced" }] });
    expect(await matchFence(join(fenced, "x"), rules)).toMatchObject({ reason: "fenced" });

    process.env.HOME = "";
    vi.mocked(homedir).mockReturnValue(root);
    await expect(run("terminal.create.before", "~/fenced/x", noHome)).rejects.toThrow(
      "is fenced by",
    );
  } finally {
    vi.mocked(homedir).mockReset();
    if (original === undefined) delete process.env.HOME;
    else process.env.HOME = original;
  }
});

it("reads the settings on every call", async () => {
  const same = hooks();
  await expect(run("terminal.create.before", fenced, same)).rejects.toThrow();
  state = ready();
  await expect(run("terminal.create.before", fenced, same)).resolves.toBeUndefined();
});

describe("workspace sources", () => {
  const create = (source: PluginHookRequests["workspace.create.before"]["source"]) =>
    hooks()["workspace.create.before"]({ request: { source } });
  // A kind this version of Paseo doesn't have.
  const unknown = (fields: object) =>
    create({ kind: "other", ...fields } as unknown as Parameters<typeof create>[0]);

  it("checks the folder of a worktree source", async () => {
    await expect(create({ kind: "worktree", cwd: fenced })).rejects.toThrow(fencedMessage());
    await expect(create({ kind: "worktree", cwd: open })).resolves.toBeUndefined();
  });

  it("leaves a worktree source with only a projectId to worktree.create.before", async () => {
    await expect(create({ kind: "worktree", projectId: "p" })).resolves.toBeUndefined();
  });

  it("still refuses a projectId-only worktree when the settings are unusable", async () => {
    state = invalid;
    await expect(create({ kind: "worktree", projectId: "p" })).rejects.toThrow(invalidMessage);
    const broken = createFenceHooks({
      ...deps(),
      readSettings: () => Promise.reject(new Error("no file")),
    });
    await expect(
      broken["workspace.create.before"]({
        request: { source: { kind: "worktree", projectId: "p" } },
      }),
    ).rejects.toThrow(invalidMessage);
  });

  // Paseo stores the lexical form of this path, which is inside the fenced folder.
  it("refuses a path whose lexical form is fenced", async () => {
    await expect(create({ kind: "directory", path: `${fenced}/link/..` })).rejects.toThrow(
      fencedMessage(),
    );
    expect(logs).toEqual([`folder-fence: refused ${fenced}/link/.. (fenced)`]);
  });

  it("allows a bare ~ with no rules", async () => {
    state = ready();
    await expect(create({ kind: "directory", path: "~" })).resolves.toBeUndefined();
  });

  it("checks every folder field of an unknown source kind", async () => {
    await expect(unknown({ path: open, cwd: fenced })).rejects.toThrow(fencedMessage());
    await expect(unknown({ path: fenced })).rejects.toThrow(fencedMessage());
    await expect(unknown({ path: open })).resolves.toBeUndefined();
  });

  it("refuses an unknown source kind with no folder, unless disabled", async () => {
    await expect(unknown({ projectId: "p" })).rejects.toThrow(
      "Folder Fence: can't tell which folder this workspace uses",
    );
    expect(notify).toHaveBeenCalledOnce();
    state = ready({ enabled: false });
    await expect(unknown({ projectId: "p" })).resolves.toBeUndefined();
  });
});

describe("worktree.create.before paths", () => {
  const create = (path: string, extra: { repoRoot?: string; source?: string }) =>
    hooks()["worktree.create.before"]({
      request: requests["worktree.create.before"](path, extra),
    });

  it("checks the repository, the source checkout and the destination", async () => {
    await expect(create(open, { repoRoot: fenced })).rejects.toThrow(fencedMessage());
    await expect(create(open, { source: fenced })).rejects.toThrow(fencedMessage());
    await expect(create(join(fenced, "new"), {})).rejects.toThrow("is fenced by");
  });

  it("stops at the first refusal", async () => {
    await expect(create(fenced, { repoRoot: fenced, source: fenced })).rejects.toThrow();
    expect(notify).toHaveBeenCalledOnce();
  });
});

describe("history opens", () => {
  const openHistory = (folder: string, fenceHooks = hooks()) =>
    fenceHooks["agent.open.before"]({
      request: requests["agent.open.before"](folder, "history"),
    });

  it("are allowed by default", async () => {
    await expect(openHistory(fenced)).resolves.toBeUndefined();
  });

  it("are checked with blockHistoryOpens", async () => {
    state = ready({ fenced: [{ path: fenced }], blockHistoryOpens: true });
    await expect(openHistory(fenced)).rejects.toThrow(fencedMessage());
    await expect(openHistory(open)).resolves.toBeUndefined();
  });

  it("are refused when the settings are invalid or unreadable", async () => {
    state = invalid;
    await expect(openHistory(open)).rejects.toThrow(invalidMessage);
    const broken = createFenceHooks({
      ...deps(),
      readSettings: () => Promise.reject(new Error("no file")),
    });
    await expect(openHistory(open, broken)).rejects.toThrow(invalidMessage);
  });
});

describe("provider rules", () => {
  const rules = (providers: string[], extra: object = {}) =>
    ready({ providerRules: [{ path: fenced, providers }], ...extra });
  const create = (folder: string, provider: string, fenceHooks = hooks()) =>
    fenceHooks["agent.create.before"]({
      request: requests["agent.create.before"](folder, provider),
    });
  const openAgent = (folder: string, provider: string, fenceHooks = hooks()) =>
    fenceHooks["agent.open.before"]({
      request: requests["agent.open.before"](folder, "interactive", provider),
    });
  const openHistory = (folder: string, provider: string, fenceHooks = hooks()) =>
    fenceHooks["agent.open.before"]({
      request: requests["agent.open.before"](folder, "history", provider),
    });
  const providerMessage = (provider: string, providers: string[]) =>
    `Folder Fence: ${provider} may not run in ${fenced}; ${fenced} allows only ${providers.join(", ")}`;

  it("allows a listed provider to create an agent", async () => {
    state = rules(["codex"]);
    await expect(create(fenced, "codex")).resolves.toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("refuses an unlisted provider creating an agent", async () => {
    state = rules(["claude"]);
    await expect(create(fenced, "codex")).rejects.toThrow(providerMessage("codex", ["claude"]));
    expect(logs).toEqual([`folder-fence: refused ${fenced} (provider)`]);
    expect(notify).toHaveBeenCalledOnce();
  });

  it("doesn't apply provider rules outside their folder", async () => {
    state = rules(["claude"]);
    await expect(create(open, "codex")).resolves.toBeUndefined();
  });

  it("refuses an unlisted provider reopening an agent", async () => {
    state = rules(["claude"]);
    await expect(openAgent(fenced, "codex")).rejects.toThrow(
      providerMessage("codex", ["claude"]),
    );
  });

  it("allows a listed provider reopening an agent", async () => {
    state = rules(["codex"]);
    await expect(openAgent(fenced, "codex")).resolves.toBeUndefined();
  });

  it("allows a history open by default", async () => {
    state = rules(["claude"]);
    await expect(openHistory(fenced, "codex")).resolves.toBeUndefined();
  });

  it("checks a history open with blockHistoryOpens", async () => {
    state = rules(["claude"], { blockHistoryOpens: true });
    await expect(openHistory(fenced, "codex")).rejects.toThrow(
      providerMessage("codex", ["claude"]),
    );
    state = rules(["codex"], { blockHistoryOpens: true });
    await expect(openHistory(fenced, "codex")).resolves.toBeUndefined();
  });

  it("refuses with invalid settings, history included", async () => {
    state = invalid;
    await expect(create(open, "codex")).rejects.toThrow(invalidMessage);
    await expect(openAgent(open, "codex")).rejects.toThrow(invalidMessage);
    await expect(openHistory(open, "codex")).rejects.toThrow(invalidMessage);
  });

  // Paseo may store the lexical form, which is inside the rule folder.
  it("checks the lexical form of the folder too", async () => {
    state = rules(["claude"]);
    await expect(create(`${fenced}/link/..`, "codex")).rejects.toThrow(
      `Folder Fence: codex may not run in ${fenced}; ${fenced} allows only claude`,
    );
  });
});

it("allows teardown without a check, even with invalid settings", async () => {
  const teardown = () =>
    hooks()["command.run.before"]({
      request: requests["command.run.before"](fenced, "teardown"),
    });
  await expect(teardown()).resolves.toBeUndefined();
  state = invalid;
  await expect(teardown()).resolves.toBeUndefined();
});

describe("refusal log and notification", () => {
  const refuse = () => run("terminal.create.before", fenced);
  const flush = () => new Promise((done) => setImmediate(done));

  it("logs the path and reason", async () => {
    await expect(refuse()).rejects.toThrow();
    expect(logs).toEqual([`folder-fence: refused ${fenced} (fenced)`]);
    state = invalid;
    await expect(refuse()).rejects.toThrow();
    expect(logs.at(-1)).toBe(`folder-fence: refused ${fenced} (invalid-settings)`);
  });

  it("notifies with a key made from the refused path", async () => {
    await expect(refuse()).rejects.toThrow();
    const hash = createHash("sha256").update(fenced).digest("hex").slice(0, 16);
    expect(notify).toHaveBeenCalledWith({
      key: `folder-fence-${hash}`,
      title: "Folder Fence refused an operation",
      body: fencedMessage(),
    });
  });

  it("doesn't wait for the notification", async () => {
    notify.mockReturnValue(new Promise(() => {}));
    await expect(refuse()).rejects.toThrow(fencedMessage());
  });

  it("keeps the refusal when notify rejects", async () => {
    notify.mockRejectedValue(new Error("offline"));
    await expect(refuse()).rejects.toThrow(new Error(fencedMessage()));
    await flush();
    expect(logs.at(-1)).toBe("folder-fence: notification failed: Error: offline");
  });

  it("keeps the refusal when notify throws", async () => {
    notify.mockImplementation(() => {
      throw new Error("not ready");
    });
    await expect(refuse()).rejects.toThrow(new Error(fencedMessage()));
    expect(logs.at(-1)).toBe("folder-fence: notification failed: Error: not ready");
  });

  it("logs a notification that wasn't sent", async () => {
    notify.mockResolvedValue({ status: "rate_limited" });
    await expect(refuse()).rejects.toThrow(new Error(fencedMessage()));
    await flush();
    expect(logs.at(-1)).toBe("folder-fence: notification rate_limited");
  });
});

it("registers the settings, the six hooks and both RPCs", async () => {
  const added = new Map<string, (payload: { request: unknown }) => Promise<unknown>>();
  const handled = new Map<string, (input: unknown) => Promise<unknown>>();
  const registerSettings = vi.fn(() => ({ read: async () => state }));
  const send = vi.fn(notify);
  contribute({
    registerSettings,
    addHook: (name: string, handler: (payload: { request: unknown }) => Promise<unknown>) =>
      added.set(name, handler),
    handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) =>
      handled.set(contract.name, handler),
    notifications: { send },
  } as unknown as PluginServerContext);

  expect(registerSettings).toHaveBeenCalledWith(fenceSettings);
  expect([...added.keys()].sort()).toEqual([...names].sort());
  expect([...handled.keys()].sort()).toEqual(["fence.check", "fence.resolve-paths"]);
  const check = handled.get("fence.check")!;
  await expect(check({ path: fenced })).resolves.toMatchObject({
    settings: "ready",
    verdict: { fenced: true, reason: "fenced" },
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const terminal = added.get("terminal.create.before")!;
  await expect(terminal({ request: requests["terminal.create.before"](fenced) })).rejects.toThrow(
    fencedMessage(),
  );
  expect(send).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalled();
  log.mockRestore();
});
