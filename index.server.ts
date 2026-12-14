import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createFenceHooks } from "./server/hooks";
import { createFenceRpc } from "./server/rpc";
import { fenceCheck, fenceResolvePaths } from "./shared/rpc";
import { fenceSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(fenceSettings);
  const hooks = createFenceHooks({
    readSettings: () => settings.read(),
    notify: (input) => server.notifications.send(input),
    log: (line) => console.log(line),
  });
  const rpc = createFenceRpc({ readSettings: () => settings.read() });
  server.addHook("workspace.create.before", hooks["workspace.create.before"]);
  server.addHook("worktree.create.before", hooks["worktree.create.before"]);
  server.addHook("agent.create.before", hooks["agent.create.before"]);
  server.addHook("agent.open.before", hooks["agent.open.before"]);
  server.addHook("terminal.create.before", hooks["terminal.create.before"]);
  server.addHook("command.run.before", hooks["command.run.before"]);
  server.handle(fenceCheck, rpc.check);
  server.handle(fenceResolvePaths, rpc.resolvePaths);
  return () => {};
}
