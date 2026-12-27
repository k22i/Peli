---
name: swarm-one-tree
description: "How ~35 worker tasks shared one working tree without worktrees or conflicts (P2/P3 features, 2026-12-27): contract commit first, one owner per file, bindings generated aside, path-scoped commits by the coordinator"
metadata:
  type: feedback
---

The user asked for a big parallel run with Sonnet 5.6 (medium) workers, no worktrees, with the main agent orchestrating, reviewing, resolving conflicts and committing. It worked with no merge conflict.

**Why:** worktrees cost merges; in one tree the only real risks are two owners of one file, half-written bindings and commits that sweep up someone else's lines.

**How to apply:**
- Commit a contract first: Go package skeletons with the bound types and signatures, settings fields, wiring in `main.go`, stub components already mounted, mocks in `test/setup.ts`. Then every worker fills in its own files.
- The coordinator keeps the hot files (`main.go`, `settings.tsx`, `__root.tsx`, `app-shell.tsx`, plists, `test/setup.ts`, `ios_boundary_test.go`, `go.mod`) and applies edits workers send.
- Generate bindings into a temporary folder and `rsync` them in: `-clean=true` empties `frontend/bindings` for seconds and breaks everyone's checks.
- Anything that touches every UI file (translations) is its own later wave, after the features land.
- Commit by path per feature as each worker is reviewed; workers never run git.
- Workers sometimes sit in `wait` on a job that has finished: check the artifact yourself and tell them so.
- Agent shells here have `LANG=C`, which fails Intl-based tests that pass for the user: use `LANG=en_US.UTF-8`.

- A 429 fails a worker without losing its files; check what it saved, and message the same worker once the window is over.
- Drive the built app safely for a last look: `HOME` and `CFFIXED_USER_HOME` set to an empty folder (no login keychain there), `PELI_DATA_DIR` and `PELI_NUVIO_URL=http://127.0.0.1:9`, a small local addon for a stream, the accessibility API to press buttons, `screencapture -l` for pictures. Never `open` a `peli://` link: it can start a copy on the user's real data.

Related: [[orca-worker-model]], [[test-suite-green]], [[local-only-git]].
