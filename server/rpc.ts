import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginSettingsState } from "@getpaseo/plugin/server";
import { fenceCheck, fenceResolvePaths } from "../shared/rpc";
import type { FenceSettings, fenceSettings } from "../shared/settings";
import { matchFolderForms } from "./forms";
import { defaultHome, describeRulePath, matchFence, matchProvider } from "./match";

export interface FenceRpcDeps {
  readSettings: () => Promise<PluginSettingsState<typeof fenceSettings.schema>>;
  home?: string;
}

/** Read-only checks for the settings screen: no logging and no notifications. */
export function createFenceRpc(deps: FenceRpcDeps) {
  /** `undefined` means invalid or unreadable, as in the hooks. Never cached. */
  async function readRules(): Promise<FenceSettings | undefined> {
    try {
      const state = await deps.readSettings();
      return state.status === "ready" ? state.values : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async check(input: RpcInput<typeof fenceCheck>): Promise<RpcOutput<typeof fenceCheck>> {
      const settings = await readRules();
      if (!settings) {
        return {
          settings: "invalid",
          verdict: {
            fenced: true,
            reason: "invalid-settings",
            message: "Folder Fence: settings are invalid",
          },
        };
      }

      const home = deps.home ?? defaultHome();
      const target = input.path;
      const verdict = await matchFolderForms(target, home, (form) =>
        matchFence(form, settings, { home }),
      );
      const provider = input.provider;
      if (verdict.fenced || provider === undefined) return { settings: "ready", verdict };
      const providerVerdict = await matchFolderForms(target, home, (form) =>
        matchProvider(form, provider, settings, { home }),
      );
      return { settings: "ready", verdict: providerVerdict };
    },

    async resolvePaths(
      input: RpcInput<typeof fenceResolvePaths>,
    ): Promise<RpcOutput<typeof fenceResolvePaths>> {
      const home = deps.home ?? defaultHome();
      const results: RpcOutput<typeof fenceResolvePaths>["results"] = [];
      // One at a time: a full list of 500 can exhaust the descriptor limit if run together.
      for (const path of input.paths) {
        results.push({ path, ...(await describeRulePath(path, { home })) });
      }
      return { results };
    },
  };
}
