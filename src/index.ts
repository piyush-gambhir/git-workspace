export {
  createCheckpoint,
  deleteCheckpoint,
  diffFromCheckpoint,
  listCheckpoints,
  pruneCheckpoints,
  restoreCheckpoint,
  type CheckpointInfo,
  type CheckpointNamespaceOptions,
  type CreateCheckpointOptions,
} from "./checkpoint.ts";
export {
  getDiff,
  type DiffFile,
  type DiffFileStatus,
  type GetDiffOptions,
  type WorkspaceDiff,
} from "./diff.ts";
export {
  GitError,
  getGitCommonDir,
  getRepoRoot,
  refExists,
  resolveRef,
  runGit,
  type GitCommandOptions,
  type GitCommandResult,
} from "./exec.ts";
export {
  getStatus,
  type StatusFile,
  type WorkspaceStatus,
} from "./status.ts";
export {
  createWorktree,
  isMainWorktree,
  listWorktrees,
  removeWorktree,
  sanitizeBranchForPath,
  type CreateWorktreeOptions,
  type RemoveWorktreeOptions,
  type WorktreeInfo,
} from "./worktree.ts";
