# Agent rules for paseo-folder-fence

A Paseo plugin that refuses to start Paseo work in fenced folders: explicit workspace and
worktree creation, agent creation and opening, terminals and worktree setup commands. `OVERVIEW.md`
states what it does and its limits; `TESTING.md` holds the test-daemon setup and the live
checklist. No plan or TODO files in the repo.

## Before you start

- Run `git fetch --all --prune` and report the branch, ahead/behind counts and uncommitted
  changes. Don't pull, rebase or switch branches on your own.
- Read `OVERVIEW.md`, then the Paseo plugin docs for the contribution you touch
  (https://paseo.sh/llms.txt lists them). If the docs and this repo disagree, follow the docs.
- Ask before a choice that is hard to undo: a new runtime dependency, a change to the settings
  schema after release, a change to what the plugin refuses by default.

## Doing the work

- One task = one observable outcome with its tests and one commit. Say how you will check it
  before you start; for a behaviour change, show the test failing first.
- Package manager: npm (the registry expects an npm lockfile). Keep `@getpaseo/plugin`, `zod`,
  TypeScript and vitest in `devDependencies`; the plugin has no runtime dependencies.
- Keep the runtime boundaries: `index.server.ts` and `server/` run in the daemon; `index.client.tsx`
  and `client/` run in the app on desktop, web, iOS and Android (React Native primitives only,
  colours from `theme.colors`); `shared/` holds Zod contracts and plain values only.
- Keep `requirements.paseo` as `paseo plugin init` wrote it; raise it only for an API the reference
  says needs a newer release.
- Hooks must stay fast (no network, no commands) and fail closed: unreadable settings refuse the
  operation.
- No real project paths, user names or machine names in code, tests, docs or screenshots. Tests
  and live checks use throwaway folders under the system temp directory.

## Checks

- Every change: `npm run typecheck` and `npm test`.
- Client changes: also the DOM audit from the paseo-plugin skill on `client/`, and a UI check on a
  wide window, a compact window and a dark theme.
- Hook changes: reinstall or `paseo plugin reload folder-fence`, confirm `paseo plugin ls` shows
  `running`, and repeat the affected rows of the live checklist in `TESTING.md` (fenced and
  unfenced, one hook at a time).
- Name every check you skipped and why. Never weaken or delete a test to get green.
- Before a release: one review by a different model than the one that wrote the change.
- Noteworthy changes go under `Unreleased` in `CHANGELOG.md` until the release.

## Git

- Branches: `feature/…`, `bugfix/…`, `refinement/…` from a fresh `origin/main`. `main` takes
  commits only through a merge the owner approves; tags and releases need the owner's yes.
- Commits: one line, `<type>: <subject>` (feat, fix, refactor, style, docs, test, build, chore),
  signed, no body, no agent or tool names, no co-author lines.
- Stage only the task's files. Never force-push.

## Publishing

Registry submission, tags and releases are outward steps: prepare them, show them to the owner,
and wait for a yes. `OVERVIEW.md` must not contain install commands (`paseo plugin add`,
`npm install`, `npm i`) and must state every known limit.
