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
