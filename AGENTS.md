# For every AI agent working on this repo

Read [CLAUDE.md](CLAUDE.md) first and follow it: it holds the rules of the code, and its first paragraph says what is in work right now and on which branch. The plan is in [docs/PLAN.md](docs/PLAN.md), each part has its own file in `docs/`.

To stay in step with other agents:

- Before you start, run `git fetch` and look at the open branches and pull requests, and at the "Now in work" line in CLAUDE.md. Do not start the same thing on a second branch.
- When you start or finish a piece, update that line, the part's file in `docs/` and the status in `docs/PLAN.md` on your branch, and push it, so the next agent sees it.
- For work that spans several changes, open a draft PR early. A branch's status files are invisible from main until merged. Read open drafts and their latest commits as well as merged PRs before resuming. Use the PR as the shared handoff for Claude and Codex.
- Push each coherent checkpoint on the task branch, including tests. Keep the PR description current with the owner, scope, latest checks, remaining tasks and any blockers. Mark untested changes as such. Never include credentials, demo databases, personal data or local build outputs. Leave the PR in draft while work remains.
- When resuming, compare the PR head with the current base, preserve uncommitted work and check the actual diff if the notes are stale. Continue on the same branch when handing off. Before finishing, fetch again and reconcile any new overlaps.
- Ask the owner before a new phase, a change of the stack, or deleting data.
