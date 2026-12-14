import type { PluginClientContext } from "@getpaseo/plugin/client";
import { FenceSettingsScreen } from "./client/settings-screen";

// Phase 3 adds the Command Center item here.
export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: "fence",
    title: "Folder Fence",
    icon: "Fence",
    Component: FenceSettingsScreen,
  });
  return () => {};
}
