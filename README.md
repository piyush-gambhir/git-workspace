# git-workspace

Zero-dependency TypeScript library for isolated git worktrees, structured live diffs, working-tree status, and non-destructive checkpoints/rollback.

Designed to be reusable across any local developer tool, CLI, PR reviewer, or coding workspace without pulling in any agent, database, or UI dependencies.

## Features

- **Worktrees:** Create, list, reuse, guard against modifying the main checkout, and cleanly remove linked git worktrees + branches.
- **Working-tree status:** NUL-safe `git status --porcelain=v2 --branch -z` parsing (branch, ahead/behind, staged, unstaged, untracked, conflicted).
- **Structured live diffs:** Per-file additions, deletions, rename detection, binary detection, and unified patches for tracked changes plus optional untracked files (against `HEAD`, `baseRef`, merge-base, or staged index).
- **Non-destructive checkpoints:** Snapshot the entire working tree (tracked + untracked files) using an isolated temporary `GIT_INDEX_FILE` under private refs (`refs/git-workspace/checkpoints/*`) without touching your real index, branch history, or `git stash`. Diff or restore any checkpoint in one call.

## Quick Start

```ts
import {
  createCheckpoint,
  createWorktree,
  getDiff,
  getStatus,
  removeWorktree,
  restoreCheckpoint,
} from "@piyush-gambhir/git-workspace";

const wt = await createWorktree({
  repoPath: "/path/to/repo",
  branch: "feat/issue-42",
  baseRef: "main",
});

const snap = await createCheckpoint(wt.path, { label: "before-edit" });
// ... files get edited or created in wt.path ...

const status = await getStatus(wt.path);
const diff = await getDiff(wt.path, { includeUntracked: true });

// Roll back all tracked + untracked edits made after the checkpoint:
await restoreCheckpoint(wt.path, snap.id);

await removeWorktree("/path/to/repo", wt.path, { deleteBranch: true });
```

## Verification

```bash
pnpm install
pnpm check
```

## Design Rationale & Open-Source Alternatives

### Backend (why this library exists)

`git-workspace` combines the best practical patterns for local coding workspaces into one zero-dependency TypeScript package: direct `execFile("git", ...)` execution (no shell injection), NUL-safe parsing, isolated worktrees with main-checkout guardrails, untracked-inclusive structured diffs, and non-destructive temp-index checkpoints.

| Alternative | Strengths | Why `git-workspace` differs |
| --- | --- | --- |
| `simple-git` | Broad general-purpose wrapper over `git` subcommands | No built-in non-destructive checkpoints, untracked-file patch generation, or main-worktree safety guards |
| `isomorphic-git` | Pure JavaScript git implementation (works in browser) | No git worktree support and slower on large local repositories |
| `nodegit` | Native libgit2 bindings | Native C build friction across Node versions and OS upgrades |
| Direct CLI patterns (e.g. T3 Code `CheckpointStore` / `Diffs`) | Fast, exact native `git` parity, private-ref checkpoints | Tightly coupled to a larger app server; `git-workspace` keeps the same proven primitives standalone and reusable |

### Frontend Diff Viewers (recommended pairings)

`git-workspace` intentionally handles backend git state and unified patch generation only. For rendering diffs in a UI, pair `getDiff()` output with one of these open-source renderers instead of building a diff viewer from scratch:

| Library | License | Best For |
| --- | --- | --- |
| `@pierre/diffs` (+ `@pierre/trees`) | Apache-2.0 | High-performance virtualized diffs, Shiki IDE-grade syntax highlighting, split/unified views, and inline comment/annotation slots (used by T3 Code) |
| `@git-diff-view/react` | MIT | GitHub-style React diff viewer consuming unified `git diff` patches directly with split/unified layouts and comment widgets |
| `diff2html` | MIT | Lightweight static patch-to-HTML rendering for reports and non-interactive previews |
| Monaco `DiffEditor` | MIT | Full in-diff code editing when read-only review is not enough |


## Website workspace

The product site lives in [`apps/web`](apps/web). From the repository root, run
`make web-dev` for a local preview on port 3000 (Python 3 and npm), or
`make web-check` to check the scripts and links and build the static site in
`apps/web/.output` with Node.js. The website has no runtime dependencies.
