# paseo-folder-fence

A [Paseo](https://paseo.sh) plugin that stops Paseo from starting work in folders you fence off.
With a folder fenced, Paseo refuses to create a workspace or worktree there, and to create or
open an agent, start a terminal or run a worktree setup command there. The refusal names the
rule. Provider rules can also limit which agent providers may run under a folder.

[OVERVIEW.md](OVERVIEW.md) describes what it does, its settings and its limits; it is the text
shown on the plugin's page in Paseo. [TESTING.md](TESTING.md) covers unit tests and live checks,
and [CHANGELOG.md](CHANGELOG.md) lists the changes in each release.

It is not a sandbox: an agent started in an allowed folder can still reach a fenced folder
through its own tools. Pair it with a sandbox plugin when you need that.

## Install

Requires Paseo 0.21.1 or later.

```bash
paseo plugin add git:mustafasoylu/paseo-folder-fence --ref v0.1.1
paseo plugin require folder-fence   # optional: the daemon won't run without the fence
```

Then open Settings → Plugins → Folder Fence to add rules.

## Develop

```bash
npm ci
npm run typecheck
npm test                      # the case-sensitive volume tests need hdiutil (macOS)
paseo plugin install "$PWD"   # on a test daemon, not your everyday one (see TESTING.md)
paseo plugin reload folder-fence
```

Layout: `index.server.ts` and `server/` run in the daemon (hooks, RPCs), `index.client.tsx` and
`client/` run in the app (settings screen, Command Center item), `shared/` holds the Zod
contracts for settings and RPCs.

## License

MIT
