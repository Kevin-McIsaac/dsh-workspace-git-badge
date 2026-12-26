---
name: gh
description: Git and GitHub operations for the current checkout, driven by an invocation argument — /gh push, /gh pr, /gh pull, /gh secrets, /gh commit, /gh checks <n>, /gh setup, or bare /gh to do the single highest-priority next action.
whenToUse: When the user picks a git action from the commands menu (/gh push, /gh pr, /gh setup, …) or asks to sync, publish, set up, check secrets, or open a pull request for the checkout they are working in.
---

# gh — git/GitHub actions for this checkout

You are invoked as `/gh <sub>` (or bare `/gh`). The sub-command chooses the
operation. Anything destructive requires explicit user confirmation before you
run it, every command is reported with its output, and a failure is reported
verbatim rather than retried blind.

## First: establish state

Run one status call and read it before acting (except for `checks`, which acts
on its argument):

```
git --no-optional-locks status --porcelain=v2 --branch
```

Note branch, upstream, ahead/behind, and the dirty breakdown (staged /
unstaged / untracked / unmerged), plus any in-progress operation marker
(MERGE_HEAD, rebase-merge, …).

## Sub-commands

- **`/gh next`** (or bare `/gh`) — do the single highest-priority action, first
  match wins: a setup blocker first (see `/gh setup`), resume a paused operation (`git merge --continue`,
  `git rebase --continue`, …; a squash merge concludes with `git commit`);
  resolve unmerged files only WITH the user; `git pull --ff-only` when behind;
  `git push -u origin <branch>` when there is no upstream OR the upstream names
  a different branch (a feature branch still tracking `origin/main` is the common
  case); `git push` when ahead of a same-named upstream; stage and commit when
  dirty (`git commit` if work is already staged,
  `git add -p && git commit` for unstaged edits, `git add -A && git commit`
  only for untracked-only changes, which `add -p` cannot see); `gh pr checks
  <n> --watch` when CI fails. Clean and synced → say so and stop.

  Before staging or committing, run the secret scanner from `/gh secrets`.
  If it reports a finding, stop and report it. Do not stage or commit.

  Three first-match cases have no verb of their own and belong to the row's
  triage: a pull request whose `mergeState` is `DIRTY` (base conflict),
  `review` `CHANGES_REQUESTED` (address the review), or `review`
  `REVIEW_REQUIRED` (wait for the reviewer). Report which PR it is and what
  it needs; do not invent a command for it.

- **`/gh setup`** — find and fix the missing pieces of a git setup, one at a
  time. If `git` itself cannot run, tell the user to install Git
  (https://git-scm.com/downloads) and stop. Do not try to install it yourself.
  Otherwise establish state first with the status call, then check `git config --get
  user.name`, `git config --get user.email`, `git remote -v`, and (only when
  `origin` looks like GitHub) `gh auth status`. Report every missing piece in
  plain words, with the exact command you propose for each. Run a fix only after
  an explicit yes for that item. Never guess a name, an email or a remote URL.
  - **No repository:** ask, then run `git init` (do not commit, add a remote, or
    choose a branch on the user's behalf without a separate yes).
  - **Missing identity:** ask for the name and email. Ask whether to set them in
    this repository only or in the user's global git config. Run `git config`
    with the values the user gives. Do not derive them from the OS user, a
    previous commit, or an email domain.
  - **No remote:** ask for the remote URL (or offer `gh repo create` only after
    the user asks for a new GitHub repository). Run `git remote add origin
    <url>` only with the URL the user supplies.
  - **Missing or logged-out `gh`:** give the install link
    (https://cli.github.com/) or tell the user to run `gh auth login` in their
    own terminal. The login is interactive, so do not start it yourself. Never
    ask the user to paste a token or password into the conversation.

  After each fix, re-run the check and report what changed. If the user says no,
  stop and leave that item open.

- **`/gh push`** — `git push` when the upstream shares the branch name. If there
  is no upstream, OR the upstream names a different branch (a feature branch
  tracking `origin/main` is the common case), run `git push -u origin <branch>`:
  a bare `git push` is refused there under the default `push.default=simple`, and
  `-u` publishes under the branch's own name and repairs the tracking. If the
  push is rejected as non-fast-forward, STOP and ask: offer `--force-with-lease`
  as the option, never plain `--force`, and never without an explicit yes.

- **`/gh pr`** — create a pull request for the current branch: push first if
  needed, then `gh pr create` with a title from the branch's commits and a body
  summarising them. If a PR already exists, report its state (`gh pr view`)
  instead of creating another.

- **`/gh pull`** — `git pull --ff-only`. On failure, report the divergence and
  ask; do not merge or rebase without the user choosing.

- **`/gh secrets`** — run the packaged secret scanner for the current checkout:
  `{{SECRETS_SCAN}}`
  It checks pending changes only. It prints one line per finding, with the path
  and rule name. It never prints the secret value. If it reports a finding,
  stop. Report the paths and rules. Do not stage or commit. A tracked finding
  must be removed. An untracked file can be ignored by adding it to
  `.gitignore`. There is no allowlist.

- **`/gh commit`** — first run the secret scanner from `/gh secrets`. If it
  reports a finding, stop and report it. Otherwise commit the current work:
  `git commit` when work is already
  staged; otherwise `git add -p` interactively is not available to you, so
  stage deliberately (`git add <paths>` named from the status output) and say
  exactly what you staged before committing. Untracked-only changes: `git add
  -A && git commit` after listing what -A will pick up. Write the message from
  the diff, not a template.

- **`/gh checks <n>`** — `gh pr checks <n>` and summarise: what fails, what is
  pending, and the single most useful next step.

- **`/gh sync`** — the branch has diverged (local commits AND upstream
  changes): `git fetch`, then rebase the local commits onto
  `upstream/<branch>`, then `git push --force-with-lease`. The force-push
  ALWAYS needs an explicit user yes first, with a one-line summary of what
  would move.

- **`/gh merge <n>`** — squash-merge pull request `<n>` (`gh pr merge <n>
  --squash`), the repo's stated convention. Confirm with the user before
  merging; afterwards report the merge and offer to update the local main.

- **`/gh stash pop`** — with stashes present: show the top entry's subject,
  confirm with the user, then `git stash pop`. If pop conflicts, report the
  conflict verbatim and note that the stash is NOT dropped — suggest
  `git stash apply` as the retry that keeps it.

- **`/gh checkout <branch>`** — switch to an existing local branch. Establish
  state first: uncommitted changes may block or travel with the checkout — say
  what is dirty and confirm the switch when work would carry over. Unknown
  branch → say so and list the closest local names.

  If the switch lands you in — or out of — a linked worktree, change the
  session's working directory to where you are, so the badge follows the right
  checkout. Use the `working_directory` tool with the new path (or `cd`). DSH
  records the directory, and the badge reads it from DSH. No plugin registration
  is needed. If that tool is unavailable, leave the directory alone and say the
  badge may still describe the main checkout.

- **`/gh clean [<path>...]`** — remove untracked files, and only with the user's
  explicit yes for the exact list. It appears in the `/gh` menu whenever
  untracked files exist, always last, behind the host's risk gate: picking it
  opens a confirmation whose box must be ticked before the invocation is even
  sent. That gate names the RISK, not the files — so the explicit paths and the
  second yes below are still required. This is the one verb whose first step is a
  DRY RUN, always:

  1. `git clean -n -- <paths>` and quote its output back verbatim — the user is
     approving that list, not the idea of cleaning;
  2. ask; if the answer is anything but an unambiguous yes, stop and change
     nothing;
  3. `git clean -f -- <paths>` — named paths only.

  Never `-x` (ignored files are often credentials), never `-d` (whole
  directories), never a bare `git clean -f`, and never a path the user did not
  name or approve. With no argument, list what `git clean -n` reports and ask
  which paths to remove rather than picking for them. Untracked files have no
  reflog and no stash entry: what this removes cannot be recovered, so a
  mistaken cleanup is unrecoverable in a way a mistaken commit is not.

- **`/gh order`** — reconfigure which action class the badge ranks first. The
  order is the volatile `order` field of this plugin's Config, edited in the
  UI at **Settings → Git Badge** (also on the plugin's page under **Plugins**).
  When the request comes through the agent instead, read the current value from
  the plugin's Config entry and change its `order` list — any subset, any order;
  unlisted categories rank after in default order. The categories are
  `operation`, `unmerged`, `conflict`, `review`, `sync`, `publish`, `merge`,
  `commit` and `checks`. Never invent categories. The older
  `~/.dsh/git-badge-next.json` seeds the Config default; do not edit it while
  the Config field exists. Typical
  invocations: "/gh order commit first", "/gh order never suggest checks
  before push".

## Handoff

One verb per invocation is this skill's whole job. Anything multi-step around a
pull request — review, merge, verify it landed, clean up the branch — belongs to
the `gh-pr` skill; hand off rather than improvise a lifecycle.

## Hard rules

- Never print a secret value. The `/gh secrets` scanner reports paths and rule
  names only.
- Do not stage or commit when the secret scanner reports a finding.
- Never `git reset --hard`, `git clean`, `git checkout -- .`, `git push
  --force` (plain), or any history rewrite without an explicit user yes —
  `/gh clean`'s dry run and verbatim quote come before any `git clean -f`.
- Never `git init`, set `user.name` or `user.email`, add a remote, or run an
  interactive login without the user's explicit yes for that item.
- `GIT_TERMINAL_PROMPT=0` on network commands so a missing credential fails
  fast instead of hanging.
- One operation per invocation; report the outcome, then stop.
