Folder Fence stops Paseo from starting work in folders you fence off. When a folder is fenced,
Paseo refuses to create a workspace or worktree there, to create or open an agent there, to
start a terminal there, and to run worktree setup commands there. The refusal names the rule
and its note, and Paseo shows it as an error and a notification.

Use it to keep agents out of client code, folders under NDA or anything you only want to
touch by hand. It guards against mistakes and stray automation, not against a hostile process.

## How it works

The plugin checks the folder of each operation before Paseo starts it. Paths are resolved on
disk first, so a symlink, `..`, a different letter case or a macOS firmlink path into a fenced
folder is still caught. A folder that doesn't exist yet, such as a new worktree destination, is
checked by the path it will have.

If the settings can't be read or don't match the expected format, every covered operation is
refused until they are fixed or reset. Turning the fence off is a setting, not a failure.

## Settings

Open Settings, then Plugins, then Folder Fence. Rules apply to the next operation without a
plugin reload.

- **Enabled**: turns the fence on or off.
- **Fenced folders**: folders where Paseo work is refused, each with an optional note that
  appears in the refusal.
- **Allow only**: when this list is not empty, everything outside these folders is refused.
- **Provider rules**: under a folder, only the listed agent providers (for example `claude`,
  `codex`) may run. Every rule that covers a folder applies, so a provider must be listed in
  all of them.
- **Block history opens**: also refuses opening an existing agent's history when that starts
  its provider. Off by default.
- **Check a path**: asks the daemon whether a folder, and optionally a provider, is allowed and
  shows the rule that decides it.

Rule paths are absolute or start with `~/`. The screen warns about a rule path that can't be
resolved on this host, such as a Windows path on a macOS daemon, because such a rule makes every
check refuse. The Command Center item "Folder Fence: check this workspace" opens the screen with
the current workspace's folder checked.

To make sure the daemon never runs without the fence, mark the plugin as required with
`paseo plugin require folder-fence`.

## Requirements

Paseo 0.21.1 or later. Tested on macOS. Linux and Windows aren't tested yet.

## Data and permissions

The plugin makes no network calls, runs no commands and installs nothing. It reads its own
settings and the file-system metadata of the folders it checks (resolving links and reading
folder identities). A refusal sends a Paseo notification that contains the refused folder and the
rule's note; Paseo delivers it to the clients connected to that host, including phone push.

## Limits

- It isn't a sandbox. An agent started in an allowed folder can still read or write a fenced
  folder through its own tools, such as a shell or file tools. Pair it with a sandbox for that.
- Any process running as the daemon's user can edit or delete the settings, or disable the
  plugin.
- Opening a folder in the app can create a workspace record without the check Folder Fence
  uses. Agents, terminals and setup commands in that workspace are still refused.
- Restoring an archived worktree whose folder is missing recreates it without the worktree
  check, so a worktree made before its folder was fenced can come back. Its agents, terminals
  and setup commands are still refused.
- Block history opens covers only opens that start the provider. The app shows an archived or
  stopped agent's chat from Paseo's stored history, so old chats of a fenced folder stay
  readable.
- Rules apply to new operations. Saving a rule doesn't stop running agent turns, open terminals,
  or terminals that Paseo restores after a restart. An open agent is checked again only when
  Paseo reopens it, for example before its next prompt once it is idle.
- Paseo's internal helper agents don't go through the agent checks.
- Plugins run their checks in plugin ID order. A plugin that runs after Folder Fence can still
  change a workspace or worktree destination, but agents, terminals and setup commands in the
  final folder are still refused.
- Teardown commands run when a worktree is archived are always allowed, so a fenced worktree
  can still be cleaned up.
- A settings file whose `values` entry is `null` reads as an empty fence, because Paseo treats
  it as defaults before the plugin sees it. Any other broken settings refuse everything.
- It covers only work that Paseo starts. Agents started outside Paseo aren't affected.
