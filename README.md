# paseo-folder-fence

A [Paseo](https://paseo.sh) plugin that stops Paseo from starting work in folders you fence off.
With a folder fenced, Paseo refuses to explicitly create a workspace or worktree there, and to
create or open an agent, start a terminal or run a worktree setup command there. The refusal
names the rule.

**Status: planning.** Nothing is implemented yet. See [plan.md](plan.md) for the design, the
limits and the phases.

It is not a sandbox: an agent started in an allowed folder can still reach a fenced folder
through its own tools. Pair it with a sandbox plugin when you need that.

`blockHistoryOpens` refuses only history opens that start the agent's provider. The Paseo app
shows an archived or stopped agent's chat from Paseo's stored timeline without opening the
agent, so old chats of a fenced folder stay readable there. The full list of limits is in
[plan.md](plan.md#limits-go-into-overviewmd-as-they-are).

## License

MIT
