import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createFenceHooks } from "./server/hooks";
import { fenceSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(fenceSettings);
  const hooks = createFenceHooks({
    readSettings: () => settings.read(),
    notify: (input) => server.notifications.send(input),
    log: (line) => console.log(line),
  });
  server.addHook("workspace.create.before", hooks["workspace.create.before"]);
  server.addHook("worktree.create.before", hooks["worktree.create.before"]);
  server.addHook("agent.create.before", hooks["agent.create.before"]);
  server.addHook("agent.open.before", hooks["agent.open.before"]);
  server.addHook("terminal.create.before", hooks["terminal.create.before"]);
  server.addHook("command.run.before", hooks["command.run.before"]);
  return () => {};
}
