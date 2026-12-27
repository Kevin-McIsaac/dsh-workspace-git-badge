# dsh-git-badge

Git status badges for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness):

- **Input-row chip** — `✚ main ↑0 ↓2 ✎3` next to the access picker, showing the git state of the workspace the current conversation is attached to. The leading glyph is the action the node half picked; with no action the chip starts at the branch name. Works on every install.
- **Hover card** — rest a pointer on the chip for what won't fit: the file breakdown (`✎3` split into staged / unstaged / untracked), the last ten commits, and the stash. Fetched only on hover, so the everyday badge pays nothing for it. The card and count tooltip are plugin-owned controls. Works on every install.
- **Click-to-act** — the next step is clickable in both hover cards. It sends the `/gh` action to the agent as a message, so the agent keeps its approval flow, and shows `Sending…`, `Sent to the agent`, `Agent is running…`, `Agent finished` or `Could not send`. The chip glyph opens the card from the keyboard.
- **PR / CI token** — `✚ main ↑0 ↓2 PR#142 ✓` when the branch has a GitHub pull request, read through your own `gh` CLI (the plugin never handles a credential). The token **links to the PR** — it opens in a new tab, and underlines when you hover or focus it. Invisible when `gh` cannot answer: not installed, not logged in, no GitHub remote, offline or rate-limited all render the unchanged chip, and a token with no URL to link to stays plain text.
- **Worktree-aware** — a session can enter a linked `git worktree` or another repository. DSH records the session's working directory (Host operations such as `enter_worktree` and `exit_worktree` change it), and the badge describes **that checkout** — its branch, counts and PR/CI token (`chore/global-skills-tiering ↑0 ↓2 PR#391 ✓` rather than `main`). A compact full-colour tree between the branch name and the sync suffix marks a linked worktree; the hover card names the tree in a `worktree` row and adds an `own checkout` row with the workspace's own directory, so the main checkout's branch and dirty state stay one hover away. The projection is a host fact, so no registration file, TTL or worktree guess is involved. A projection change pushes a refresh over SSE, so the chip follows within about one second. A workspace-targeted request always reports the checkout the registry owns.
- **Setup and health** — a folder that is not a git repository yet, a `git` that cannot run, a missing `user.name`/`user.email`, or a missing or logged-out `gh` appears on the badge and its hover cards. A blocking setup issue (no repository, missing `git`, missing identity) leads the action; a missing GitHub login stays a hint. A missing remote has its own publish warning and action after the first commit. `/gh setup` fixes one item at a time and asks before each change. Setup changes appear quickly: a new `.git` folder is noticed at once. When setup creates a new repository, its `git init` approval also writes a `README.md` when no README exists. The new file starts with `# README` and then says "Repo initialised by [dsh-workspace-git-badge](https://github.com/Kevin-McIsaac/dsh-workspace-git-badge)." All badge labels, explanations, and Settings page text are available in English and Chinese.
- **Secret warning** — pending changes are scanned for high-confidence tokens, private keys, and sensitive file names. A finding shows a red key glyph and a `secrets` row in both hover cards, removes the commit suggestion, and offers `/gh secrets`. The scanner reports paths and rule names only, never the secret value. The badge checks pending changes only. Untracked files can be ignored with `.gitignore`; tracked findings must be removed. There is no allowlist. The `/gh commit` skill refuses while a finding exists. No git hook is installed, so a terminal `git commit` is not blocked.
- **Safe first publish** — after the first commit, a repository with no remote shows a warning in both hover cards — "this work exists only on this computer" — and a clickable `/gh publish` action. The badge offers the Save/commit step before Publish. An empty repository shows a no-commits warning. If `/gh publish` runs before the first commit, it offers to make that commit after the pending scan and a yes. The flow then scans every commit and the pending changes, reports paths and rule names only, stops on a finding, suggests `.gitignore` entries for untracked findings, asks for private or public visibility (private by default), creates the GitHub repository, and asks again before the first push. The `/gh` menu lists `/gh publish` as a standing option.
- **Sidebar session-row action glyph** — each session row shows the ONE thing that conversation needs from you: `setup`, `secret`, `resume`, `resolve`, `sync`, `pull`, `update`, `push`, `publish`, `merge`, `commit`, `review`, `fix CI`, or `in sync` when there is nothing to do. The node half is the single authority: it ranks the rules and attaches a `rowToken` and its `rowSeverity` to every status response, so the chip, the picker and the row cannot drift. It is triage rather than status: `merge` appears only when GitHub itself reports `mergeStateStatus: CLEAN`, and every waiting state (draft, blocked, checks still running) stays silent. The token renders as a single coloured icon, in the row's trailing icon strip after the time label and at the head of the input chip: red for a secret warning, a conflict, a paused operation or a failing build, amber for a requested review or a missing remote, green for `merge`, quiet blue for routine sync, and amber for the `in sync` disc when commits are not yet merged. It stays hidden while a turn is running, because the checkout is still moving and a suggestion would describe a state that is about to change. With nothing to do the node emits `in sync`, so a session is never iconless: a disc in both surfaces, green when the branch is the default branch or its work is merged, amber when commits are not yet merged. The same hover card explains it. Hovering the row opens the row's usual hover card, which renders the action as a label/value row — the icon, the word and the reason (`↑ push — no upstream configured`) — beside the checkout and the pull request. **No patch and no install step:** the glyph rides upstream's own `sidebar.session.row.trailing` seat, and the explanation rides `sidebar.session.row.hover`, so both work on a pristine install.
- **Nothing on workspace rows.** A workspace cannot know which worktree its conversations are using, so a per-workspace badge could only guess or report the main checkout. The token is on the session row for that reason.

There is no drawn status mark: the leading **icon** is the node half's action token, and its colour is the severity. The same icon leads the input chip and sits in the session row's trailing strip. Five tokens are drawn arrows, the idle verdict is a drawn disc, the secret warning is a drawn key, and the rest are text glyphs. The card's `worktree` row names a linked checkout.

Event-driven freshness: working trees are watched and updates push over SSE — badges flip within ~1s of any commit, stage, or edit, including inside a linked worktree the session entered. One `git status --porcelain=v2` per sample, shared by every surface pointing at the same checkout, plus at most one `gh` read per repository-and-branch per ~20s and at most one `gh auth status` health read per repository per ~60s. The status API takes **no path**: the caller passes a session id (chip and sidebar rows) or a workspace id, and the server resolves the directory itself.

Diagrams, the hover card's full field list and a walkthrough for git newcomers live
in the [repo README](https://github.com/Kevin-McIsaac/dsh-workspace-git-badge) —
this file is the npm-facing summary.

## Install

```bash
dsh plugin --profile web add dsh-git-badge
```

Restart the web process, refresh the browser. Requires Node.js 24.9 or newer, DSH 0.2.2-rc.1 or newer, and `git` on PATH. The running DSH release can require a newer Node: DSH 0.3.0-rc.4 requires Node.js 24.22.3 or newer in the 24.x line, or 26.13.1 or newer. `gh`, on PATH and authenticated, is optional — it enables the PR/CI token, and a missing or logged-out `gh` shows as a setup hint.

**No seam patch and no CLI.** The badge reads DSH's own `workingDirectory`
projection, so it follows the checkout a session entered without a registration
step. The `/gh` skill is registered at runtime, not copied into your home.

## Sidebar technical details

Both surfaces ride upstream seats: the status icon on
`sidebar.session.row.trailing` (the icon strip after the time label, hidden
while the row is hovered), the hover card on `sidebar.session.row.hover`.
The chip's branch hover card and count tooltip are plugin-owned controls; the
plugin loads no Harness client package as a module for them.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT
