# Testing

## Unit tests

```bash
npm ci
npm run typecheck
npm test      # the case-sensitive volume tests need hdiutil (macOS)
```

## Live checks on a test daemon

Don't run live checks on the daemon that runs your own agents. A broken hook, or the
invalid-settings row below, would block every agent and terminal on it. Use a separate daemon
with its own home and port, and stop it when you're done.

```bash
FFD="$TMPDIR/ff-daemon"
mkdir -p "$FFD"
printf '%s' '{"version":1,"pluginsEnabled":true,"daemon":{"listen":"127.0.0.1:6868"}}' > "$FFD/config.json"
paseo daemon start --home "$FFD"
paseo --host 127.0.0.1:6868 plugin install "$PWD"
paseo --host 127.0.0.1:6868 plugin ls        # folder-fence must show running
paseo daemon stop --home "$FFD"              # when done
```

If you run these commands from inside a Paseo agent, unset that agent's `PASEO_*` variables
first. Otherwise `paseo run` uses the agent's workspace.

### Seeding settings without the app

Host settings live in `<daemon home>/plugin-settings/folder-fence/fence.json` as
`{"version":1,"values":{…}}`. Write the file, then reload the plugin:

```bash
mkdir -p "$FFD/plugin-settings/folder-fence"
printf '%s' '{"version":1,"values":{"fenced":[{"path":"/path/to/fenced-repo"}]}}' \
  > "$FFD/plugin-settings/folder-fence/fence.json"
paseo --host 127.0.0.1:6868 plugin reload folder-fence
```

### Checklist

Use throwaway folders under `$TMPDIR`, never real projects:
- `fenced-repo`: a scratch Git repo with one commit, plus its fence rule;
- `open-repo`: a scratch repo with no rule.

Check each row twice:
- fenced: refused, with the rule shown;
- unfenced: works.

Run one hook at a time, so that a refusal by one hook can't hide a broken one.

| # | Operation | Hook under test | Setup |
|---|---|---|---|
| 1 | Create a workspace for a folder | `workspace.create.before` | `paseo run --new-workspace local` |
| 2 | Create a worktree from the repo | `worktree.create.before` (`repoRoot`) | fence added before the create |
| 3 | Create a worktree whose destination is inside a fenced folder | `worktree.create.before` (`path`) | source repo unfenced |
| 4 | Create an agent in an existing workspace | `agent.create.before` | workspace made before the rule |
| 5 | Reopen a stopped agent | `agent.open.before` (interactive) | `paseo agent reload`, agent made before the rule |
| 6 | Open an agent's history | `agent.open.before` (history) | `blockHistoryOpens` off (allowed), then on |
| 7 | Open a terminal in an existing workspace | `terminal.create.before` | workspace made before the rule |
| 8 | Run setup in an existing worktree | `command.run.before` (setup) | worktree and `paseo.json` made before the rule |
| 9 | Archive that worktree | `command.run.before` (teardown) | teardown runs (default) |
| 10 | Invalid settings (unknown key) | all | every row above refused |
| 11 | `enabled: false` | all | every row above allowed |

After each install or reload, `paseo plugin ls` must show `running`.
