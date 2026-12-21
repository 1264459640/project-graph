# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues in the user's own fork:
`1264459640/project-graph`.

Never create or edit issues in `graphif/project-graph` or
`2128cz/project-graph` unless the user explicitly changes this configuration.
In this clone, run `gh repo set-default origin` so `gh` resolves the fork by
default. When the target is not guaranteed, pass
`--repo 1264459640/project-graph` explicitly.

## Conventions

- **Create an issue**:
  `gh issue create --repo 1264459640/project-graph --title "..." --body "..."`.
  Use your shell's multiline here-document or here-string for long bodies.
- **Read an issue**:
  `gh issue view <number> --repo 1264459640/project-graph --json number,title,body,labels,comments`.
- **List issues**:
  `gh issue list --repo 1264459640/project-graph --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`
  with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**:
  `gh issue create --repo 1264459640/project-graph --parent <parent> ...`, or
  `gh issue edit --repo 1264459640/project-graph <parent> --add-sub-issue <child>`
  afterwards (`gh` 2.94+). Older `gh`:
  `gh api --method POST repos/1264459640/project-graph/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`.
  Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's native issue dependencies are the canonical,
  UI-visible representation. Add an edge with
  `gh issue create --repo 1264459640/project-graph --blocked-by <n>,<n> ...` or
  `gh issue edit --repo 1264459640/project-graph <child> --add-blocked-by <blocker>`
  (`gh` 2.94+). Older `gh`:
  `gh api --method POST repos/1264459640/project-graph/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`,
  where `<blocker-db-id>` is the blocker's numeric database id
  (`gh api repos/1264459640/project-graph/issues/<n> --jq .id`, not the
  `#number` or `node_id`). Where dependencies are unavailable, fall back to a
  `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is
  unblocked when every blocker is closed.
- **Count open blockers**:
  `gh api repos/1264459640/project-graph/issues/<n> --jq .issue_dependencies_summary.blocked_by`
  (open blockers only; 0 means startable).
  `gh issue view <n> --repo 1264459640/project-graph --json blockedBy` also
  lists closed blockers, so filter it:
  `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**:
  `gh issue comment <number> --repo 1264459640/project-graph --body "..."`.
- **Apply / remove labels**:
  `gh issue edit <number> --repo 1264459640/project-graph --add-label "..."` /
  `--remove-label "..."`.
- **Close**: post the explanation with
  `gh issue comment <number> --repo 1264459640/project-graph --body "..."`,
  then `gh issue close <number> --repo 1264459640/project-graph`. On an
  already-closed issue, `gh issue close --comment` drops the comment and still
  exits 0.

Before any issue write, verify the target:

```sh
gh repo view 1264459640/project-graph --json nameWithOwner,hasIssuesEnabled
```

It must report `1264459640/project-graph` with `hasIssuesEnabled: true`.

File issues only into the user's own repo. Never file into `graphif/project-graph`
or `2128cz/project-graph` unless the user explicitly asks and has permission.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external
PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using
the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --repo 1264459640/project-graph`, then
  `gh pr view <number> --repo 1264459640/project-graph --comments` (off a TTY,
  `--comments` prints only the comments, not the body), and
  `gh pr diff <number> --repo 1264459640/project-graph` for the diff.
- **List external PRs for triage**:
  `gh api --paginate 'repos/1264459640/project-graph/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**:
  `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be
either: resolve with `gh pr view 42 --repo 1264459640/project-graph` and fall
back to `gh issue view 42 --repo 1264459640/project-graph`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue in `1264459640/project-graph`.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as
tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes /
  Decisions-so-far / Fog body.
  `gh issue create --repo 1264459640/project-graph --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see
  **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled,
  add the child to a task list in the map body and put `Part of #<map>` at the
  top of the child body. Labels: `wayfinder:<type>`
  (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is
  assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open sub-issues with no assignee and no
  open blocker, in map order; the first wins.
  `gh api --paginate repos/1264459640/project-graph/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`.
  Without sub-issues, read the children from the map's task list instead, and
  drop any with an assignee or an open issue in its `Blocked by` line.
- **Claim**: `gh issue edit <n> --repo 1264459640/project-graph --add-assignee @me`,
  the session's first write.
- **Resolve**: `gh issue comment <n> --repo 1264459640/project-graph --body "<answer>"`,
  then `gh issue close <n> --repo 1264459640/project-graph`, then add a context
  pointer (gist + link) under the map's `## Decisions so far` heading.
