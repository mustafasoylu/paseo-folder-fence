# Folder Fence: plan

Status: phases 1–4 merged; v0.1.0 tagged and checked from Git. Next: the registry submission (phase 5 task 2), waiting for Mustafa.
Paseo used for this plan: 0.21.1 (daemon and app). Docs read on 2026-12-14:
[hooks](https://paseo.sh/docs/plugins/hooks.md), [reference](https://paseo.sh/docs/plugins/reference.md),
[publishing](https://paseo.sh/docs/plugins/publishing.md). Plan reviewed by Codex on 2026-12-14
(eight findings, all folded in below).

## Goal

A Paseo plugin that stops Paseo from starting work in folders you fence off. Paseo then refuses
to explicitly create a workspace or worktree there, and to create or open an agent, start a
terminal, or run a worktree setup command whose folder falls under a fenced path. The refusal
names the rule. Later phases add rules that allow only some providers under a folder, and a
settings screen.

**Done when (whole plugin):** the plugin is installed from its published source on a test daemon
and reaches `running`. Every row of the live checklist below passes (refused when fenced, allowed
when not). Unit tests cover the path matching and each hook handler. The listing has been
submitted to the registry with an `OVERVIEW.md` that states the limits.

## Why

- Paseo has no built-in folder policy. Any client, CLI call, MCP tool or agent can start an agent
  or a terminal in any folder that the daemon user can read.
- Real need: one machine holds several clients' code, or code that must never be handled by
  some agent providers. A rule that holds for every entry point is safer than remembering it.
- Hooks that Paseo waits on can refuse an operation by throwing, so the refusal is enforced by
  the daemon and is not just a warning shown in the app.

## Existing plugins (registry checked 2026-12-14, getpaseo/plugins at 5088b8c, 492 plugins)

None of them decides *where* Paseo may start work. The closest ones:

| Plugin | What it does | Difference |
|---|---|---|
| `bendavid/workspace-sandbox` | Runs a workspace's agents and terminals in a container, microVM or Bubblewrap sandbox (Linux) | Limits what an agent sees *inside* a workspace; doesn't refuse a workspace |
| `spacedock-dev/safehouse` | Wraps new agents in macOS `sandbox-exec` through Agent Safehouse | Same: limits file access per agent, needs an outside tool |
| `assistedly-inc/scoped-inventory` | One read-only inventory tool for admin-picked workspaces | Unrelated purpose; only shares the "policy file" idea |
| `tomgrin10/session-guard` | Pauses agents at quota limits | Different meaning of "guard" |
| `domencai/remote-hand` | Remote file tools limited to project roots | Scopes its own tools only |

Folder Fence works alongside the sandbox plugins. The sandbox limits what an agent can reach;
the fence decides whether the agent starts at all.

## Design

### Settings (host scope, `defineSettings`)

```ts
// shared/settings.ts (sketch)
const rulePath = z.string().refine(isAbsoluteOrHome, "must be absolute or start with ~/");
{
  id: "fence", scope: "host", version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    fenced: z.array(z.object({ path: rulePath, note: z.string().max(200).optional() }).strict())
      .default([]),
    allowOnly: z.array(rulePath).default([]), // when non-empty, everything outside is fenced
    blockHistoryOpens: z.boolean().default(false),
    providerRules: z.array(z.object({ path: rulePath, providers: z.array(z.string().min(1)).min(1), note: z.string().max(200).optional() }).strict()).default([]),
  }).strict(),                                // unknown keys make the document invalid
}
```

- `.strict()` everywhere, so a typo such as `{"fence": [...]}` makes the document `invalid`
  instead of parsing as an empty fence.
- Parsing `{}` gives an empty, enabled fence that allows everything, so installing the plugin
  changes nothing until rules are added. A missing or deleted settings document also gets these
  defaults from Paseo, so deleting it clears the fence (a listed limit, like disabling the plugin).
- A rule path is capped at 4096 characters, the same limit as the check RPC.

### Path matching (`server/match.ts`, unit-tested)

- Expand a leading `~/` to the daemon user's home. Rule paths must be absolute after that.
- Resolve with the file system, never by string: run `fs.realpath.native` on the whole path so
  `..` is applied after symlinks are followed (`/base/link/..` where `link` → `/fenced/child`
  resolves to `/fenced`, as the OS would).
- For a path that doesn't exist yet (a new worktree destination), find the longest existing
  prefix, resolve it, and append the missing components. The missing tail must not contain `..`
  or `.`; if it does, refuse.
- Any error other than "does not exist" (permission denied, symlink loop, dangling link) gives a
  refusal, never an allow.
- Rule paths are resolved the same way when they are checked.
- A rule path that resolves to something other than a folder (a regular file, for example) refuses
  every check.
- Compare whole path segments: `/code/a` fences `/code/a` and `/code/a/x`, not `/code/ab`.
- Case (checked in task 2): `realpath.native` returns the on-disk case and Unicode form on macOS,
  so existing folders are compared exactly. It can't correct folders that don't exist yet, so the
  missing part of a `fenced` rule is compared ignoring case and Unicode form (refuses more, never
  less); `allowOnly` always compares exactly. Cost: on a case-sensitive volume a fenced folder that
  doesn't exist yet also refuses other spellings of its name.
- Same folder, other path (found in task 2): `realpath` keeps macOS firmlink paths such as
  `/System/Volumes/Data/…`, so string comparison alone lets a fenced folder be reached through
  them. Containment is therefore also checked by identity: a target is under a rule root when any
  existing ancestor has the root's device and inode. For a rule root that doesn't exist yet, the
  deepest existing folder of the root is identified instead, and the target must have that folder
  as an ancestor followed by the root's missing names.
- Order: if `allowOnly` is non-empty and the path is under none of its roots, it is fenced. Then a
  path under any `fenced` root is fenced. The first matching rule is reported.

### Hook coverage

| Hook | Path checked | On a fenced path |
|---|---|---|
| `workspace.create.before` | the source folder: `source.path` for a directory, `source.cwd` for a worktree. A worktree request with only a `projectId` has no folder here; it is checked in `worktree.create.before` | throw: no workspace |
| `worktree.create.before` | `repoRoot`, `sourceCheckout` and the destination `path` | throw: no `git worktree add` |
| `agent.create.before` | `config.cwd` | throw: no agent |
| `agent.open.before` | `cwd`, for `purpose: "interactive"`; also `history` when `blockHistoryOpens` is on or the settings are invalid | throw: agent doesn't start or resume |
| `terminal.create.before` | `cwd` | throw: no terminal |
| `command.run.before` | `cwd`, for `setup`. `teardown` is allowed by default so archiving can still clean up a worktree (open question 2) | throw: command refused |

- `providerRules`: under a rule folder, only the listed agent providers may run. Every rule that covers the folder applies, so the provider must be listed in all of them; checked in `agent.create.before` (`config.provider`) and `agent.open.before` (`provider`, under the same history rule), for the requested and the lexical form of the folder, after the fence check. Provider IDs compare exactly (case-sensitive). Error text: `Folder Fence: <provider> may not run in <path>; <rule path> allows only <p1>, <p2> (<note>)`.
- Error text: `Folder Fence: <path> is fenced by <rule path>` plus the note, if any.
- `agent.open.before` also catches agents that existed before a rule was added, but only when they
  are opened again (see limits).
- Each refusal is logged. A notification is sent best-effort (`server.notifications.send`, key =
  short hash of the path, well under the 128-character cap). Paseo de-duplicates sends for 60
  seconds and rate-limits them, so not every refusal notifies. A failed or rejected send is
  caught and logged; it never replaces the refusal error.

### Failure policy

- Settings `invalid`, or `read()` rejects: fail closed. Every covered operation is refused with
  `Folder Fence: settings are invalid`, history opens included. `enabled: false` turns the fence
  off on purpose.
- Docs recommend marking the plugin as required (`paseo plugin require folder-fence`), so the
  daemon won't start or keep running without it.
- Each hook stays far below Paseo's 30-second limit: only `realpath` and `stat` calls, no network.

### Limits (go into OVERVIEW.md as they are)

- Not a sandbox. An agent started in an allowed folder can still read or write a fenced folder
  through its own tools (shell, file tools). Pair it with a sandbox plugin or the harness's own
  deny rules for that.
- Any process running as the daemon user can edit or delete the settings, or disable the plugin.
  The fence protects against mistakes and stray automation, not against a hostile local process.
- Directory lookup (opening a folder in the app, `client.workspaces.open`) can create a workspace
  without `workspace.create.before`. The fence can't stop that workspace record, but its agents,
  terminals and setup commands are still refused.
- Restoring a missing archived worktree recreates it at its recorded path without either
  `worktree.create` hook, so a worktree made before its folder was fenced can come back. Its
  agents, terminals and setup are still refused.
- `blockHistoryOpens` covers only history opens that start the provider. The app shows an
  archived or stopped agent from Paseo's stored timeline without opening it, so old chats of a
  fenced folder stay readable in the app.
- Rules apply to new operations. Saving a rule doesn't stop running turns, open terminals or
  surviving terminals that Paseo adopts after a restart. An open agent is checked again only when
  Paseo reopens it (for example after a plugin reload, before its next prompt once it is idle).
- Paseo's private internal helper agents don't pass the agent hooks.
- Hooks of other plugins run in plugin-ID order. A plugin that runs after Folder Fence can still
  rewrite a workspace source or worktree destination. The agent, terminal and command hooks check
  the final folder, so work there is still refused.
- Covers only what Paseo starts. Agents started outside Paseo are out of scope.
- A settings file whose `values` is `null` reads as the defaults (an empty fence), because Paseo
  turns it into an empty object before the plugin sees it. Any other broken settings refuse.

### Data and network

No network calls, no commands, nothing installed. The plugin reads its settings and the file
system metadata of checked paths. Refusal notifications contain the refused path and the rule
note; Paseo delivers them to the clients connected to that host (desktop, web, phone push).

## Way of working (agreed 2026-12-14)

- One branch per phase, `feature/fence-phase-<n>`, from a fresh `origin/main`; each task is one
  commit on it. Merging into `main` needs Mustafa's yes.
- The orchestrating agent owns every task: it writes the brief, checks the result, commits and
  pushes. Implementation is delegated through Paseo agents in this repo:
  - easy tasks (bounded code with a clear spec): OpenCode with a DeepSeek model;
  - harder tasks (path resolution edge cases, hook wiring, the settings screen): a Claude agent
    on Mustafa's Claude subscription, model chosen per task.
- Each brief holds the task text, its "done when", the files it may touch, and the rules: tests
  first and shown failing, no commits, no new dependencies, no real paths, runtime boundaries
  from `AGENTS.md`. The orchestrator then runs `npm run typecheck` and `npm test` itself and
  confirms the tests fail without the implementation. At most two fix rounds per task with the
  implementing agent; after that the orchestrator finishes the task and says so.
- Environment-heavy tasks (scaffold, daemon setup, live checklist, publishing) stay with the
  orchestrator.
- Phase end: a Codex review on the Sol model (`codex exec -m gpt-6.2-sol -s read-only review
  "Review git diff origin/main...HEAD only. Goal: … Done when: …"`), because Codex quota is
  scarce; at most two fix rounds, then a Paseo notification to Mustafa and a pause until he
  answers.

## Test daemon

Live checks never use the daemon that runs Mustafa's own agents: a broken hook or the
fail-closed row (invalid settings) would block every agent and terminal on it. They run on a
separate daemon with its own home under `$TMPDIR` and its own port, started and stopped for each
check session. The plugin is installed on the everyday daemon only after it is published, and
only with an empty fence.

```bash
FFD="$TMPDIR/ff-daemon"            # throwaway home; outside a sandbox, $TMPDIR is /var/folders/…
mkdir -p "$FFD"
printf '%s' '{"version":1,"pluginsEnabled":true,"daemon":{"listen":"127.0.0.1:6868"}}' > "$FFD/config.json"
paseo daemon start --home "$FFD"
paseo --host 127.0.0.1:6868 plugin install "$PWD"   # every plugin command goes through --host
paseo --host 127.0.0.1:6868 plugin ls               # folder-fence must be running
paseo daemon stop --home "$FFD"                     # at the end of the session
```

### Seeding the settings

Host settings live in `<daemon home>/plugin-settings/<plugin id>/<settings id>.json` as
`{"version":<schema version>,"values":{…}}` (Paseo source, `bootstrap.ts` and
`plugins/settings/index.ts`; confirmed on 0.21.1 with a probe plugin). The server handle can only
`read()` and `subscribe()`; saving needs a client. Until the settings screen exists, seed the
fence by writing the file and reloading the plugin:

```bash
mkdir -p "$FFD/plugin-settings/folder-fence"
printf '%s' '{"version":1,"values":{"fenced":[{"path":"/path/to/fenced-repo"}]}}' \
  > "$FFD/plugin-settings/folder-fence/fence.json"
chmod 600 "$FFD/plugin-settings/folder-fence/fence.json"
paseo --host 127.0.0.1:6868 plugin reload folder-fence
```

A missing file reads as `ready` with schema defaults and revision `"missing"`. A file with an
unknown key under a `.strict()` schema reads as `invalid` with the Zod message (checked with the
probe), which is what the fail-closed policy relies on.

## Live checklist

Run on the test daemon with throwaway folders under `$TMPDIR`: a scratch git repo `fenced-repo` with
one commit, its fence rule, and an unfenced scratch repo `open-repo`. Never real projects.
Before the settings screen exists, seed the settings document on the daemon (phase 1 task 1 finds
where Paseo stores it and records that here; confirm with `read()` in the plugin log). Each row is
checked fenced (refused, rule text shown) and unfenced (works), one hook at a time, so a refusal by
one hook can't hide a broken one.

| # | Operation | Hook under test | How to set it up |
|---|---|---|---|
| 1 | Create a workspace for a folder | `workspace.create.before` | CLI or app, explicit create |
| 2 | Create a worktree from the repo | `worktree.create.before` (`repoRoot`) | fence added before the create |
| 3 | Create a worktree whose destination is inside a fenced folder | `worktree.create.before` (`path`) | source repo unfenced |
| 4 | Create an agent in an existing workspace | `agent.create.before` | workspace made before the rule |
| 5 | Reopen a stopped agent | `agent.open.before` (interactive) | agent made before the rule |
| 6 | Open an agent's history | `agent.open.before` (history) | once with `blockHistoryOpens` off (allowed), once on (refused) |
| 7 | Open a terminal in an existing workspace | `terminal.create.before` | workspace made before the rule |
| 8 | Run setup in an existing worktree ("Run setup") | `command.run.before` (setup) | worktree and `paseo.json` made before the rule |
| 9 | Archive that worktree | `command.run.before` (teardown) | teardown runs (default) |
| 10 | Invalid settings (unknown key) | all | every row above refused, history included |
| 11 | `enabled: false` | all | every row above allowed |

`paseo run` needs a prompt: `paseo run --cwd <dir> "say hi"`. After each install or reload,
`paseo plugin ls` must show `running`.

## Phases

Each phase ends with its checks, one commit per task, and a review checkpoint for Mustafa before
the next phase builds on it.

### Phase 0: repo and plan (done 2026-12-14)

Repo `mustafasoylu/paseo-folder-fence`, `AGENTS.md`, this plan, Paseo project on the MacBook.

### Phase 1: core fence, server only

1. Scaffold with `paseo plugin init` into this repo (keep `requirements.paseo` as written, keep the
   client entry for phase 3), add vitest, find where host settings are stored and how to seed
   them. Done when: `npm run typecheck` passes, the plugin installs from the folder and reaches
   `running`, and the seeding steps are recorded in the live checklist.
2. `shared/settings.ts` and `server/match.ts` with unit tests: `~`, symlinked rule and target,
   `link/..`, missing destination, `..` in a missing tail, permission error and symlink loop
   (refused), segment boundary, case on a case-insensitive and a case-sensitive volume (a disk
   image under `$TMPDIR`), trailing slash, `allowOnly`, relative rule and unknown key rejected.
   Done when: the tests fail before the matcher exists and pass after.
3. Wire the six hooks in `index.server.ts` with a shared `check(path)`, the failure policy and
   best-effort notifications. Read the `workspace.create.before` source shapes from the installed
   `@getpaseo/plugin` and `@getpaseo/protocol` types first. Unit-test each handler with fake
   requests: fenced, unfenced, invalid settings, `read()` rejecting, `enabled: false`, failing
   notification send. Done when: those tests pass.
4. Live checklist rows 1–11 on the test daemon. Done when: each result is recorded under
   "Results".

Checkpoint: Codex review of the phase on Sol (see "Way of working"), then Mustafa.

### Phase 2: provider rules

1. `providerRules`: under a path, only the listed providers may run. Check `config.provider` in
   `agent.create.before` and `provider` in `agent.open.before` (covers a provider switch on
   resume). Unit tests first. Done when: tests pass and new live rows (disallowed provider
   refused, listed provider allowed, in create and in reopen) pass.

Checkpoint: Codex review, then Mustafa.

### Phase 3: settings screen and checks in the app

1. RPC `fence.check({ path })`, returning fenced or allowed and the matching rule, used by the UI.
   `fence.check({ path, provider? })` → `{ settings, verdict }` and `fence.resolve-paths({ paths })` → `{ results }` (`path`, `ok`, `resolved?`, `problem?`).
2. `addSettingsScreen` (warn when a rule path can't be resolved on this host, e.g. a Windows path
   on a macOS daemon, since it makes every check refuse): list, add and remove fenced paths, `allowOnly` roots and provider rules
   with `SettingsSection`, `SettingsCard`, `SettingsInput`, `SettingsSwitch`; a "Check a path"
   row that calls the RPC. React Native only; run the DOM audit from the paseo-plugin skill.
3. Command Center item "Folder Fence: check this workspace".
   Opens the settings screen with the workspace folder pre-filled and checked, since the client
   has no toast API outside components.
   Done when: `ui-audit` passes on a wide window, a compact window and a dark theme, and a rule
   saved in the screen refuses a *new* covered operation (live row 4 or 7) without a plugin reload.

Checkpoint: Codex review, screenshots to Mustafa.

### Phase 4: listing material

What the registry needs (publishing guide and the registry's `REVIEW.md`, read 2026-12-14):

- `paseo-plugin.json`: `name` ("Folder Fence"), a one-sentence `description`, `icon` (optional,
  package-relative PNG; SVG not accepted) and `media` (PNG, JPG, WebP or GIF; the first image is
  the card thumbnail). Paths are relative to the manifest, inside the plugin folder (`assets/`).
- The settings screen from phase 3 is a visual interface, so at least one English screenshot of
  it is required, taken with Paseo set to Settings → Language → English, with sample paths only.
- `OVERVIEW.md` beside the manifest, in order: what it does, how it works, setup (settings,
  supported OS and Paseo versions), capabilities, settings, data access and the limits above.
  Plain factual sentence case; no marketing, badges, changelog, contributing or licence sections.
  The validator rejects `paseo plugin add`, `npm install` and `npm i` anywhere in it.
- Reviewers inspect the artifact without running it and record capabilities (file-system reads,
  notifications); the overview should state those plainly so the scorecard matches.
- Optional, not planned: `zh-CN` translations (`translations` in the manifest, `OVERVIEW.zh-CN.md`)
  and `funding` links.

Tasks:

1. Research the open details: icon size and style used by listed plugins (check a few records
   in getpaseo/plugins), the categories offered by the submission form, and how listings show
   a hook-only plugin's capabilities. Record the answers in this section. (Done 2026-12-14, see
   "Research results (task 4.1)".)
2. Icon: a simple PNG at the size found in task 1, stored in `assets/`. Mustafa picks it.
3. Screenshots of the settings screen (wide, light and dark) with sample paths under `/tmp` or
   `~/example`, in `assets/`. Mustafa picks the card thumbnail.
4. `OVERVIEW.md`, README (install and development commands), manifest fields, and a draft of
   the submission text (title, source, categories, image URLs). Done when: the overview has no
   install commands, states every limit, and Mustafa approves the wording.

#### Research results (task 4.1)

Public sources only, read 2026-12-14: the publishing guide
(<https://paseo.sh/docs/plugins/publishing.md>), the registry repo `getpaseo/plugins` on `main`
(<https://github.com/getpaseo/plugins>), its `scripts/lib/metadata.ts`, `listing.ts`, `record.ts`,
`media.ts`, `issue.ts`, `categories.json` and the issue form, and the rendered
<https://paseo.sh/plugins> page. No issue or PR was opened.

**1. Icon size and shape.** The docs state no pixel size, shape or transparency rule. The only
stated rules are format and location: "`icon` | Optional package-relative PNG" and "SVG and
extensionless attachment URLs are not accepted as registry media"
(publishing.md). The registry reader requires a relative path ending in `.png`
(`metadata.ts`: `invalid("icon", "a relative PNG path inside the package, such as assets/icon.png")`),
and a record override must be a PNG URL (`record.ts`: `listing.icon must be an https PNG URL`).

Measured icon files in `getpaseo/plugins` under `assets/`:

| Plugin | Size | Alpha |
|---|---|---|
| `tomgrin10/defer` | 256×256 | yes |
| `tomgrin10/graphite` | 256×256 | yes |
| `tomgrin10/session-guard` | 256×256 | yes |
| `tomgrin10/vitals` | 256×256 | yes |
| `tomgrin10/transfer` | 256×256 | yes |
| `vercel-labs/vercel-sandbox` | 512×512 | no |

So: square PNG is the norm, 256×256 the common size, transparency common but not required.
The site draws the icon with `object-cover` in a rounded slot (`<img … class="h-full w-full
rounded-[inherit] object-cover"/>` on paseo.sh/plugins), which is why a non-square image would be
cropped. 256×256 is enough for every rendered size.

**2. Media and screenshots.** No pixel size, aspect ratio, count or byte limit is published, and
the registry code sets none. `media.ts` validates each entry only as an HTTPS image
(`png|jpe?g|webp|gif`) or video (`mp4|webm`) URL, then checks it with a HEAD request: HTTP 200 and
an `image/*`/`video/*` content type, 16 requests in flight, 10 s timeout. Local paths are allowed
and are resolved against the pinned artifact (`metadata.ts`: "an HTTPS image/video URL or a
relative path inside the package").

The first image is the card thumbnail: "The first image is the card thumbnail; videos supplement
it." (publishing.md), and "Media keep their declared order; cards use the first image." (README.md).
The card on paseo.sh/plugins is `aspect-[16/10]` with `object-cover`, so a 16:10 image is shown
uncropped; the registry's own card example
`assets/vercel-labs/vercel-sandbox/card.png` is 1600×1000. Listed screenshots vary widely
(measured examples: 517×700, 1121×977, 2172×1550, 2800×1800, 3600×2338), so no ratio is enforced.
Recommendation: 1600×1000 for the first image, any sane size after it.

**3. Categories.** The form offers exactly these labels, in this order
(`.github/ISSUE_TEMPLATE/submit-plugin.yml`): "Daemon management", "Themes", "Providers",
"Orchestration", "Git", "Workspaces", "Sidebar", "Extras", "Utils". The form note is "What does it
do? Tick everything that fits. The first tick is the main one." `categories.json` gives each a
one-line description, for example "Daemon management" → "Manage hosts, daemon jobs, resources,
approvals, and MCP servers." and "Workspaces" → "Add workspace panels and tabs for boards,
browsers, documents, and terminals."

Best fit: **Daemon management**, as the only category about daemon-level policy. There is no
safety or guardrail category. The plan's second tick, **Workspaces**, is a weak fit: its blurb is
about panels and tabs, not about gating workspace creation. Categories are not a blocker either
way, because "Missing categories are completed by the reviewer" (BOTS.md) and reviewers may change
them.

**4. Capabilities.** They are reviewer-written, not author-declared, and live in a `review` block
on the record: "write a `review` block onto `plugins/<owner>/<slug>.json` so Paseo's website and app
display what you checked and what capabilities the plugin uses" (REVIEW.md). Each entry is
`{id, label, summary, details?}`, for example `cap.subprocesses` / "Local commands". REVIEW.md:
"Keep `capabilities` neutral and separate from `notes`. Purposeful capabilities … are factual
disclosures and never lower `score`". The submitter has no capability field at all: the manifest
reader (`metadata.ts`) reads only `id`, `build`, `description`, `name`, `icon`, `media`,
`translations`, `links`, `funding` and `requirements`.

Observed ids in a 120-record sample: `cap.subprocesses` 28, `cap.filesystem` 24, `cap.network` 20,
`cap.agents` 13, `cap.credentials` 6, `cap.files` 5, `cap.ui` 5, `cap.settings` 4,
`cap.notifications` 2, and a long tail. There is no `cap.hooks` and no `cap.rpc` (GitHub code search
in the repo returns 0 for both), so hooks and RPCs are not a scorecard line. For Folder Fence the
likely entries are `cap.filesystem` (path metadata reads), `cap.notifications` (refusal notices) and
`cap.ui` (the settings screen); the hooks themselves belong in the overview prose.

**5. The submission.** It is a GitHub issue from a form, not a PR: `.github/ISSUE_TEMPLATE/
submit-plugin.yml` has exactly two body fields, **Source** (required input: "Paste the link or the
source you install it from.") and **Categories** (the checkboxes above). The title carries the
name: "Open the submission form and use your plugin's name as the issue title" and "The submission
bot saves the issue title as `listing.name`" (README.md). The bot then "opens a review PR
containing your submission" and intake writes `submissions/<issue>.json` — "Intake parses the
source and carries author-supplied references and categories into `submissions/<issue>.json`"
(BOTS.md). The reviewer writes the record and removes the submission file.

For a Git source pinned to a tag, the Source field is the install expression plus the reference:
"Include the version or Git reference if you want a specific release reviewed"
(publishing.md). `issue.ts` accepts the reference as a `#v0.1.0` suffix on the URL, or as
`ref: v0.1.0` / `commit: <sha>` on a following line. The record then pins it as
`"artifact": {"kind": "git", "remote": "https://github.com/<owner>/<repo>.git", "commit": "<40
hex>", "tag": "v0.1.0"}` (as in `bendavid/workspace-sandbox`, `tag` `v0.6.0`).

`paseo-plugin.json` beyond `name`, `description`, `icon` and `media`: `id` is required and must
match `/^[a-z][a-z0-9-]*$/`; `description` is required for a Git artifact (an npm listing uses the
package description instead). Also read when present: `requirements` (`{paseo, app}` semver
ranges), `translations`, `links`, `funding`, `build`. Not read from the manifest: `homepage`,
`repository`, `license`, `categories`, `keywords`; unknown keys are ignored. Repository and
categories come from the registry record (the reviewer writes them), `license` is read only from an
npm package's metadata, and `homepage` only from npm, where it adds a "Website" link. So the current
manifest needs nothing more.

**6. What a hook-only plugin with a settings screen could fail on in `REVIEW.md`.**
- Media: "Themes, workspace panels and other visual plugin interfaces need at least one image
  showing that interface." The settings screen is a visual interface, so English screenshots are
  required; publishing.md adds "An icon alone does not meet this requirement."
- Data access must be described: reviewers inspect "Filesystem operations: what is read, written or
  deleted and the user's control over it." The overview has to state the path reads and the refusal
  notifications, or the page and scorecard disagree.
- Overview content: "Every published listing needs an accurate overview and a one-sentence
  description", and the validator rejects `paseo plugin add`, `npm install` and `npm i` anywhere in
  it. No unsupported claims.
- Lockfile: not a risk here, because "Plugins using only host libraries and development
  dependencies need no runtime lock" (publishing.md) and this plugin has no runtime dependencies.
- Build and execution: reviewers "Never install, build, import, require, or run plugin code". Plain,
  readable TypeScript with no bundling or obfuscation is what they need; nothing here installs at
  runtime.
- Git pin: "Confirm the commit exists and a recorded tag still identifies it" — the tag must not
  move after review.
- Not blockers: categories (reviewer completes them), the overview (we ship `OVERVIEW.md`), and
  identity (the record's owner must match the GitHub repository owner).

Checkpoint: Mustafa reviews icon, screenshots, overview and submission draft.

### Phase 5: publish (needs Mustafa's yes for each outward step)

1. Tag `v0.1.0`, install it on a test daemon with
   `paseo plugin add git:mustafasoylu/paseo-folder-fence --ref v0.1.0` (the Git form in the publishing guide), and run the whole
   live checklist again.
2. Submit through the registry form (github.com/getpaseo/plugins, "submit plugin"), categories
   `daemon-management` and `workspaces`, Git source at the tag.

## Decisions (Mustafa, 2026-12-14)

1. History opens are allowed by default and refused with `blockHistoryOpens`.
2. Teardown commands in a fenced folder are allowed by default so archiving can clean up.
3. Publish through Git only; no npm package.
4. `blockHistoryOpens` stays as it is. Its limit (old chats stay readable in the app, live row 6)
   is accepted and stated in the README and `OVERVIEW.md`.

## Results

### Phase 1 task 1 (2026-12-14)

- Scaffolded with `paseo plugin init` (Paseo 0.21.1) in a temp folder and copied in; plugin ID
  `folder-fence`, `requirements.paseo` `>=0.21.1` as written. Client and server entries are
  empty placeholders; the scaffold's greeting example was dropped.
- vitest `^4.1.12` added (vitest 5 needs `@types/node` 22+, the scaffold pins 20). npm 10.9
  crashes on this tree (`Cannot read properties of null (reading 'edgesOut')`), so the lockfile
  was written with `npx npm@11 install`; `npm ci` with npm 10 installs from it. Tests live in
  `test/`, outside the published `files`.
- `npm run typecheck` and `npm test` pass (manifest test). Installed from the folder on the test
  daemon: `running`. Settings location and seeding recorded above.

### Phase 1 task 2 (2026-12-14)

- Implemented by a Sonnet 5.5 agent, tests first (confirmed: without `shared/settings.ts` and
  `server/match.ts` the suites fail on the missing modules). One fix round: the agent found the
  `/System/Volumes/Data` firmlink bypass; containment now also matches by device and inode.
- 53 tests pass outside the sandbox. The case-sensitive disk-image tests need `hdiutil`, which
  the Bash sandbox refuses (`Device not configured`), so `npm test` must run unsandboxed there.
- Not tested: a `stat` error after a successful `realpath` (no reliable way to cause one).

### Phase 1 task 3 (2026-12-14)

- Same agent, tests first (without `server/hooks.ts` the hook suite fails on the missing module).
  101 tests pass outside the sandbox.
- From the installed types: workspace sources are `directory` (`path`) and `worktree` (`cwd?`);
  `agent.open.before` purposes are `interactive` and `history`; `command.run.before` has
  `purpose: "setup" | "teardown"`. No mismatch with this plan.
- Choices: an unknown workspace source kind is checked by its `path`/`cwd` strings, else refused;
  settings are read once per hook call. Paseo wraps the error, so users see
  `Plugin folder-fence <hook> failed: Folder Fence: …`.

### Phase 1 task 4: live checklist (2026-12-14, test daemon on 127.0.0.1:6868, Paseo 0.21.1)

Driven with the CLI (`paseo --host 127.0.0.1:6868 …` with the caller's `PASEO_*` variables
unset, otherwise `run` targets the caller's workspace). Agents used OpenCode Go DeepSeek V4.1
Flash with a one-word prompt. Scratch repos must not be on `main` or an unprefixed branch: the
git guard blocks those commits, so they use `feature/scratch`.

| # | Fenced | Unfenced | Notes |
|---|---|---|---|
| 1 | refused by `workspace.create.before`, rule shown | workspace and agent created | `run --new-workspace local` |
| 2 | refused by `workspace.create.before` (source `cwd`) | worktree created | the CLI always sends the source `cwd`, so the `repoRoot` check in `worktree.create.before` is covered by unit tests only |
| 3 | refused by `worktree.create.before` (`path` under the fenced worktree root) | worktree created | source repo unfenced |
| 4 | refused by `agent.create.before` | agent created | `run --workspace <made before the rule>` |
| 5 | refused by `agent.open.before` | reloaded | `paseo agent reload <made before the rule>` |
| 6 | not refused, also with `blockHistoryOpens` | archived chat shown | the app shows an archived agent from Paseo's stored timeline without an `agent.open` (also after a daemon restart); see the limit on history opens |
| 7 | refused by `terminal.create.before` | terminal created | `terminal create --workspace <made before the rule>` |
| 8 | not reachable | setup ran at creation | 0.21.1 has no "Run setup" action (menus, Command Center, explorer); setup only runs at worktree creation, after `worktree.create.before` checked the same path. Covered by unit tests |
| 9 | archive allowed, worktree removed | – | fenced worktree workspace archived from the app; teardown not refused |
| 10 | rows 1, 3, 4, 5, 7 refused with `settings are invalid` on open folders | – | unknown key `fence` |
| 11 | rows 1, 3, 4, 5, 7 allowed on fenced folders | – | `enabled: false` |

Repeated refusals of one path logged `notification deduplicated`, as expected.

Rows 6, 8 and 9 were driven in headless Chromium (`playwright-core` in a temp folder, using the
cached Playwright Chromium) against the test daemon's own web app: `features.webUi` in its
`config.json` with `distDir` pointing at `Paseo.app/Contents/Resources/app-dist`. The everyday
app and daemon were not touched.

Seen in the app: opening a workspace whose agent sits in a fenced folder makes the app retry
resuming that agent (after about 1, 2 and 4 seconds); each try is refused by `agent.open.before`,
but the tab keeps showing the old chat without an error. The user learns of it from the first
notification or when sending a message.

### Phase 1 review (2026-12-14)

- First review (Codex, default model) found six issues. Five were fixed in round 1 (90af6c2):
  - a path that goes through a link and back with `..` is now checked both as written and as
    resolved;
  - a worktree workspace with only a project ID now reads the settings and refuses when they're
    invalid;
  - case folding works for σ/ς;
  - a path through a regular file is refused;
  - a bare `~` means the home folder.
  The sixth (`values: null` reads as defaults) can't be fixed in the plugin and is now a limit.
- Second review (Codex on Sol) found three. All were fixed in round 2 (1dc063c):
  - a missing fenced root is now also matched by the identity of its deepest existing folder,
    which closes the firmlink limit;
  - case folding now covers ß/ẞ;
  - home is taken from `HOME` first, as Paseo does.
- 116/116 tests pass outside the sandbox; typecheck passes. That used up both fix rounds, so no
  third review ran (Codex quota is scarce).

### Phase 2 task 1: provider rules (2026-12-14)

- Implemented by OpenCode (DeepSeek V4.1 Flash) in one pass with no fix round. Before the
  implementation 119 of the new tests failed; afterwards typecheck passes and 136/136 tests pass
  outside the sandbox.
- Live rows on the test daemon (Paseo 0.21.1, plugin reloaded after each seed):

| Row | Setup | Result |
|---|---|---|
| Create, unlisted provider | rule `fenced-plain` → `claude`; `opencode` agent in `fenced-plain` | refused by `agent.create.before` with the provider message and note |
| Create outside the rule | same rule; `opencode` agent in `open-plain` | allowed, the agent ran |
| Create, listed provider | rule → `opencode` | allowed, the agent ran |
| Reopen after the rule changes | rule → `claude`; prompt the existing `opencode` agent | refused by `agent.open.before`, the agent stays idle |
| Reopen, listed again | rule → `opencode`, `claude`; prompt again | allowed, the agent completed |

- A provider switch on resume isn't reachable from the CLI. The unit tests cover it, because
  `agent.open.before` checks the provider it is given.

### Phase 2 review (2026-12-14, Codex on Sol)

- One finding: a provider rule that points to a regular file matched no folder and so silently
  allowed every provider. Fixed in fdafcb2: such a rule now refuses every provider check. (A
  `fenced` rule on a file can't hide a folder, and an `allowOnly` entry on a file already refuses
  everything outside it.) Typecheck passes; 137/137 tests pass.
- The re-review found nothing. One fix round used.

### Phase 3 (2026-12-14)

- Task 1, RPCs `fence.check` and `fence.resolve-paths` (DeepSeek). Paseo only accepts lowercase RPC
  names, so the plan's `fence.resolvePaths` became `fence.resolve-paths`.
- A rule path whose deepest existing part isn't a folder now refuses every check, for every rule
  kind (DeepSeek), so the screen's warning holds.
- Task 2, the settings screen (Sonnet). Task 3, the Command Center item (DeepSeek). The item opens
  the settings screen with the workspace folder pre-filled and checked, because the client has no
  toast API outside components.
- UI checks on the test daemon's web UI in headless Chromium, on a wide window (1400×900), a
  compact one (390×844) and the dark theme. Checked:
  - adding a rule saves it, and a relative path is rejected inline;
  - removing works;
  - a Windows path shows the warning and refuses every check;
  - invalid settings show the warning, Reload and Reset, and Reset restores defaults;
  - "Check a path" works;
  - the Command Center item opens the screen with a refusal shown.
- A rule added in the screen refused a new agent with no plugin reload, both for a fenced folder
  and for a provider rule.
- Review (Codex on Sol), two fix rounds:
  - round 1 (6622bae): `fence.check` without a provider still validates provider rule roots;
    folder paths aren't trimmed; add-form drafts survive a failed reload; rule paths are capped
    at 4096 characters;
  - round 2: the check draft survives reloads; over-long paths get their own error.
  No third review.
- Typecheck passes, 188/188 tests pass and the DOM audit is empty. Not unit-tested, because there's
  no component test harness: keeping the drafts across reloads.

### Phase 4 (2026-12-14)

- Task 2, icon. Mustafa rejected three picket-fence drafts. A DeepSeek agent and I then drew three
  new concepts; Mustafa picked the shield. It's in `assets/icon.png` (256×256 with alpha), with its
  source in `assets/icon.svg`. The app shows a lettered tile ("F") for a plugin installed from a
  folder, even with `icon` set in the manifest, so the icon only appears on the registry listing.
  The screenshots therefore show the "F" tile.
- Task 3, screenshots. Four 1600×1000 shots of the test daemon's web UI, light and dark:
  `settings-light`, `check-dark`, `settings-dark`, `check-light`. Sample paths only
  (`~/clients/acme`, `/tmp/example/...`). They're cropped so the host name and the plugin's
  source path don't show. `settings-light.png` comes first in `media`, so it's the card thumbnail
  until Mustafa picks one.
- Task 4. The overview and README are committed in 04f4a8c, and the manifest has `icon` and
  `media`. A grep finds no install commands in `OVERVIEW.md`, and it states every limit above.
- Submission draft. This is the registry's GitHub issue form; it has only two fields:
  - Source: `git:mustafasoylu/paseo-folder-fence#v0.1.0` (after the v0.1.0 tag in phase 5).
  - Categories: Daemon management.
  - Images come from `media` in the manifest, so the form needs no image URLs.

### Phase 4 checkpoint and phase 5 task 1 (2026-12-14)

- Mustafa kept `settings-light.png` as the card thumbnail and approved the overview wording.
  Phase 4 was merged into `main` (157b562).
- Version 0.1.0 (7dc3d76) was merged (82a8b5e) and tagged `v0.1.0` (signed).
- On the test daemon, the folder install was replaced with
  `paseo plugin add git:mustafasoylu/paseo-folder-fence --ref v0.1.0`; it shows `running` at commit
  82a8b5e. Live checklist rerun from the CLI:
  - Fenced, each refused with the rule and its note shown:
    - row 1 by `workspace.create.before`;
    - row 2 by `worktree.create.before` (in phase 1 the workspace hook caught it first);
    - row 3 by `worktree.create.before`, for a destination under a fenced worktree root;
    - row 4 by `agent.create.before`;
    - row 5 by `agent.open.before`;
    - row 7 by `terminal.create.before`.
  - Unfenced: rows 1, 2, 4, 5 and 7 worked.
  - Row 10, invalid settings: rows 1, 2, 4, 5 and 7 were refused with "settings are invalid" on
    unfenced folders.
  - Row 11, `enabled: false`: rows 1, 2, 4, 5 and 7 were allowed on fenced folders.
  - Not rerun: rows 6, 8 and 9. They were app-only observations in phase 1, with nothing refused,
    and their code hasn't changed since.
- Submission: the issue for task 2 is drafted (title "Folder Fence"; Source
  `git:mustafasoylu/paseo-folder-fence#v0.1.0`; category Daemon management only, since research
  found Workspaces a weak fit). Opening it is waiting for Mustafa.

