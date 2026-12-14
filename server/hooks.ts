import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type {
  PluginHookRequests,
  PluginNotificationSendInput,
  PluginNotificationSendResult,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import type { FenceSettings, fenceSettings } from "../shared/settings";
import { defaultHome, expandHome, matchFence, matchProvider } from "./match";

export interface FenceHookDeps {
  readSettings: () => Promise<PluginSettingsState<typeof fenceSettings.schema>>;
  notify: (input: PluginNotificationSendInput) => Promise<PluginNotificationSendResult>;
  log: (line: string) => void;
  home?: string;
}

export type FenceHooks = {
  [Name in keyof PluginHookRequests]: (payload: {
    request: PluginHookRequests[Name];
  }) => Promise<void>;
};

export function createFenceHooks(deps: FenceHookDeps): FenceHooks {
  /** `undefined` means invalid or unreadable. Never cached: rules change at runtime. */
  async function readSettings(): Promise<FenceSettings | undefined> {
    try {
      const state = await deps.readSettings();
      return state.status === "ready" ? state.values : undefined;
    } catch {
      return undefined;
    }
  }

  // Not awaited by the caller: a slow or broken notification must not change the refusal.
  function notify(path: string, message: string) {
    const failed = (error: unknown) => deps.log(`folder-fence: notification failed: ${error}`);
    const hash = createHash("sha256").update(path).digest("hex").slice(0, 16);
    try {
      deps
        .notify({
          key: `folder-fence-${hash}`,
          title: "Folder Fence refused an operation",
          body: message,
        })
        .then(({ status }) => {
          if (status !== "sent") deps.log(`folder-fence: notification ${status}`);
        })
        .catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  function refuse(path: string, reason: string, message: string): never {
    deps.log(`folder-fence: refused ${path} (${reason})`);
    notify(path, message);
    throw new Error(message);
  }

  /** With no paths, only the settings are checked. */
  async function enforce(settings: FenceSettings | undefined, ...paths: string[]) {
    if (!settings) {
      refuse(paths[0] ?? "(no folder)", "invalid-settings", "Folder Fence: settings are invalid");
    }
    const home = deps.home ?? defaultHome();
    for (const path of paths) {
      // Paseo may keep the lexical form (`link/..` collapsed as text), so both must be allowed.
      const lexical = resolve(expandHome(path, home));
      for (const form of new Set([path, lexical])) {
        const verdict = await matchFence(form, settings, { home });
        if (verdict.fenced) refuse(path, verdict.reason, verdict.message);
      }
    }
  }

  /** Provider rules run after the fence check, on both forms of the folder as `enforce` does. */
  async function enforceProvider(
    settings: FenceSettings | undefined,
    provider: string,
    path: string,
  ) {
    if (!settings) {
      refuse(path, "invalid-settings", "Folder Fence: settings are invalid");
    }
    const home = deps.home ?? defaultHome();
    const lexical = resolve(expandHome(path, home));
    for (const form of new Set([path, lexical])) {
      const verdict = await matchProvider(form, provider, settings, { home });
      if (verdict.fenced) refuse(path, verdict.reason, verdict.message);
    }
  }

  const check = async (...paths: string[]) => enforce(await readSettings(), ...paths);

  /** A source kind this code doesn't know: check what looks like a folder, else refuse. */
  async function checkUnknownSource(source: object) {
    const { path, cwd } = source as Record<string, unknown>;
    const folders = [path, cwd].filter((value) => typeof value === "string");
    const settings = await readSettings();
    if (folders.length) return enforce(settings, ...folders);
    if (settings && !settings.enabled) return;
    refuse(
      "(no folder)",
      "unknown-source",
      "Folder Fence: can't tell which folder this workspace uses",
    );
  }

  return {
    "workspace.create.before": async ({ request: { source } }) => {
      if (source.kind === "directory") return check(source.path);
      // With only a projectId there is no folder yet; worktree.create.before has it.
      if (source.kind === "worktree") {
        return check(...(source.cwd === undefined ? [] : [source.cwd]));
      }
      return checkUnknownSource(source);
    },
    "worktree.create.before": async ({ request }) => {
      const { repoRoot, sourceCheckout, path } = request;
      await check(...[repoRoot, sourceCheckout, path].filter((value) => value !== undefined));
    },
    "agent.create.before": async ({ request }) => {
      const settings = await readSettings();
      await enforce(settings, request.config.cwd);
      await enforceProvider(settings, request.config.provider, request.config.cwd);
    },
    "agent.open.before": async ({ request }) => {
      const settings = await readSettings();
      if (request.purpose === "history" && settings && !settings.blockHistoryOpens) return;
      await enforce(settings, request.cwd);
      await enforceProvider(settings, request.provider, request.cwd);
    },
    "terminal.create.before": async ({ request }) => check(request.cwd),
    // Teardown stays allowed so that archiving can still clean up a fenced worktree.
    "command.run.before": async ({ request }) => {
      if (request.purpose !== "teardown") await check(request.cwd);
    },
  };
}
