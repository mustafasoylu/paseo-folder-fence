import type { PluginClientContext } from "@getpaseo/plugin/client";
import { setPendingCheck } from "./client/pending-check";
import { FenceSettingsScreen } from "./client/settings-screen";

// The settings screen has no toast API outside its own components, so the item opens it
// with the workspace's folder already being checked.
export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: "fence",
    title: "Folder Fence",
    icon: "Fence",
    Component: FenceSettingsScreen,
  });
  client.addCommandCenterItem({
    id: "check-workspace",
    context: "workspace",
    title: "Folder Fence: check this workspace",
    icon: "ShieldCheck",
    keywords: ["fence", "folder"],
    onSelect({ workspace, openSettings }) {
      setPendingCheck(workspace.directory);
      openSettings("fence");
    },
  });
  return () => {};
}
