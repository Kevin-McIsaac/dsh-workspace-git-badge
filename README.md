# dsh-git-badge

Git status badges for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

[![tests](https://github.com/Kevin-McIsaac/dsh-workspace-git-badge/actions/workflows/test.yml/badge.svg)](https://github.com/Kevin-McIsaac/dsh-workspace-git-badge/actions/workflows/test.yml)

## Why 

Most agent workflow failures happen quietly: branches drift, uncommitted files are left behind, 
and approved PRs or failed builds sit unnoticed. This plugin brings repository 
awareness directly into your workflow:

1. **At-a-glance session status**: branch, file counts and PR/CI state on the input box. When the session is working in a linked [`git worktree`](#worktrees), the badge follows that tree rather than the main checkout.

<img src="docs/images/chip.png" width="340" alt="Dark-mode input chip: a blue push arrow, the linked-worktree tree mark, the branch feat/worktree-aware-chip, base counts ↑2 ↓0 main, a file count of 3, and a passing PR#18 token">

2. **Actionable session overview**: pinpoints the session requiring attention. The session row's trailing strip shows what git action is needed, e.g., push, publish, merge. The row's hover card lists this icon, the action and the reason (`↑ push — no upstream configured`). The chip leads with the same icon, and a checkout with nothing to do shows an `in sync` disc — green when nothing is outstanding, amber when commits are not yet merged — so a session is never iconless. A repository with no remote shows the publish warning instead. The next step is clickable in the hover card: it sends that `/gh` action to the agent and shows the send state. The chip glyph opens the card from the keyboard.

<img src="docs/images/session-rows.png" width="288" alt="Dark-mode sidebar session rows: a green in-sync disc, a red cross for failing CI, a green merge glyph for a merge-ready pull request, and a blue push arrow">

3. **Setup and health states**: the badge stays visible when the folder is not a git repository yet, or when `git` cannot run. A setup gear opens a card that names the missing piece: a repository, a missing `git`, your name and email, or a missing or logged-out `gh`. Blocking setup (no repository, missing `git`, missing identity) leads the next action; a missing GitHub login stays a hint. A missing remote is a publish warning with its own action after the first commit. The `/gh setup` verb guides each fix and asks before it changes anything. Setup changes appear quickly: a new `.git` folder is noticed at once. When setup creates a new repository, its `git init` approval also writes a `README.md` when no README exists. The new file starts with `# README` and then says "Repo initialised by [dsh-workspace-git-badge](https://github.com/Kevin-McIsaac/dsh-workspace-git-badge)." All badge labels, explanations, and Settings page text are available in English and Chinese.

4. **Secret warning**: pending changes are scanned for high-confidence tokens, private keys, and sensitive file names. A finding shows a red key glyph, lists the paths and rule names in both hover cards, removes the commit suggestion, and offers `/gh secrets`. The scanner reports paths and rule names only, never the secret value. The badge checks pending changes only. Untracked files can be ignored with `.gitignore`; tracked findings must be removed. There is no allowlist. The `/gh commit` skill refuses while a finding exists. No git hook is installed, so a terminal `git commit` is not blocked.

5. **Safe first publish**: after the first commit, a repository with no remote shows a warning in both hover cards — "this work exists only on this computer" — and a clickable `/gh publish` action. The badge offers the Save/commit step before Publish. An empty repository shows a no-commits warning. If `/gh publish` runs before the first commit, it offers to make that commit after the pending scan and a yes. The flow then scans every commit and the pending changes, reports paths and rule names only, stops on a finding, suggests `.gitignore` entries for untracked findings, asks for private or public visibility (private by default), creates the GitHub repository, and asks again before the first push. The `/gh` menu lists `/gh publish` as a standing option.

The chip and the row update within seconds of any commit, checkout, stage or file
edit — including inside a linked [worktree](#worktrees) for safe isolation of parallel DSH sessions.

## Install

Use the plugin market place or install manually:

```bash
dsh plugin --profile web add dsh-git-badge     # marketplace Install does this step
```

Then **restart the web process** and refresh the browser. That is the whole
install: every surface rides an upstream slot, so there is nothing to patch and
no second step.


## Sidebar technical details

The status icon renders using the upstream
`sidebar.session.row.trailing` seat — the row's icon strip after the time label,
before the pin marker. It stays mounted in every non-blank row state, so a
status dot never hides it, and the strip hides while the row is hovered. The
hover-card provenance line rides upstream's own `sidebar.session.row.hover` seat
as well. The chip's branch hover card and count tooltip are plugin-owned
controls. The plugin loads no Harness client package as a module for them.


## Testing

See [`TESTING.md`](TESTING.md) — clean-profile boot (customer simulation) and the
gotchas list. In `dsh-git-badge`, run `npm install --no-package-lock` and then
`npm test`. That runs the whole suite (parser, real temp repositories, resolution, SSE, the
watcher, every `gh` degradation path and the rendered surfaces) with no DSH and
no restart.

## Worktrees

A worktree isolates each session to ensure it does not step on another
session's work, e.g., change or delete the branch, modify the same file.

### The challenge
A session can enter a worktree that is not its original workspace. Without
the session's current directory, the badge would keep reporting the main
checkout: the wrong branch, the wrong counts, the wrong pull request.

### The solution
DSH records the session's working directory. Host operations change it; in
current DSH, use `enter_worktree` and `exit_worktree`. The badge reads that
projection on every request. When the projection changes, the plugin pushes a
refresh over SSE, so the badge follows within about one second. Enter or leave
the worktree with those tools and the badge follows it. A compact full-colour
tree between the branch name and the sync suffix marks a linked worktree. No
plugin registration and no file on disk are involved. A workspace-targeted
request still reports the checkout the registry owns.

## Requirements

- Node.js ≥ 24.9, `git` on PATH
- DSH 0.2.2-rc.1 or newer with the `web` profile
- The running DSH release can require a newer Node. DSH 0.3.0-rc.4 requires
  Node.js 24.22.3 or newer in the 24.x line, or 26.13.1 or newer.
- `gh` on PATH, authenticated, for the PR/CI token and the row's `merge`/`review`
  actions. If it is missing or logged out, the badge still works and setup
  reports the missing login as a hint.

## License

[MIT](LICENSE)
