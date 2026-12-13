import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { GitError, getRepoRoot, refExists, runGit } from "./exec.ts";

export interface WorktreeInfo {
  readonly path: string;
  readonly headOid: string | null;
  readonly branch: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  readonly isMain: boolean;
}

export interface CreateWorktreeOptions {
  /** Any directory inside the source git repository. */
  readonly repoPath: string;
  /** Target branch name to create or attach in the new worktree. */
  readonly branch: string;
  /** Optional explicit destination path for the new worktree. */
  readonly worktreePath?: string;
  /** Optional root folder used when deriving a default worktree path. */
  readonly worktreeRoot?: string;
  /** Base commit/ref when creating a brand-new branch (defaults to HEAD). */
  readonly baseRef?: string;
  /** If true and `branch` is already checked out in a linked worktree, return it instead of failing. */
  readonly reuseExisting?: boolean;
}

export interface RemoveWorktreeOptions {
  /** Force removal even if the worktree has uncommitted changes. */
  readonly force?: boolean;
  /** Also delete the worktree's branch after removal (uses -D when force is true, else -d). */
  readonly deleteBranch?: boolean;
}

export function sanitizeBranchForPath(branch: string): string {
  const cleaned = branch
    .trim()
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned || "worktree";
}

async function canonicalPath(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return path.resolve(target);
  }
}

export async function listWorktrees(repoPath: string): Promise<WorktreeInfo[]> {
  const res = await runGit(["worktree", "list", "--porcelain"], { cwd: repoPath });
  const blocks = res.stdout
    .split(/\r?\n\r?\n/u)
    .map((b) => b.trim())
    .filter(Boolean);

  const worktrees: WorktreeInfo[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/u);
    let wtPath = "";
    let headOid: string | null = null;
    let branch: string | null = null;
    let detached = false;
    let bare = false;
    let locked = false;
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        wtPath = path.resolve(line.slice("worktree ".length));
      } else if (line.startsWith("HEAD ")) {
        const val = line.slice("HEAD ".length).trim();
        headOid = /^0+$/u.test(val) ? null : val;
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        detached = true;
      } else if (line === "bare") {
        bare = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        locked = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      }
    }

    if (wtPath) {
      worktrees.push({
        path: wtPath,
        headOid,
        branch,
        detached,
        bare,
        locked,
        prunable,
        isMain: i === 0,
      });
    }
  }
  return worktrees;
}

/**
 * Returns true if `candidatePath` points to the repository's primary (main) checkout.
 * Useful as a guardrail before mutating files or deleting a workspace.
 */
export async function isMainWorktree(repoPath: string, candidatePath: string): Promise<boolean> {
  const worktrees = await listWorktrees(repoPath);
  const main = worktrees.find((w) => w.isMain);
  if (!main) return false;
  const [mainCanon, candCanon] = await Promise.all([
    canonicalPath(main.path),
    canonicalPath(candidatePath),
  ]);
  return mainCanon === candCanon;
}

export async function createWorktree(options: CreateWorktreeOptions): Promise<WorktreeInfo> {
  const branch = options.branch.trim();
  if (!branch) {
    throw new GitError("Branch name must not be empty.", {
      args: ["worktree", "add"],
      cwd: options.repoPath,
      exitCode: null,
      stderr: "",
    });
  }

  const root = await getRepoRoot(options.repoPath);
  const existing = await listWorktrees(root);
  const alreadyCheckedOut = existing.find((w) => w.branch === branch);
  if (alreadyCheckedOut) {
    if (options.reuseExisting && !alreadyCheckedOut.isMain) {
      return alreadyCheckedOut;
    }
    throw new GitError(
      `Branch "${branch}" is already checked out at ${alreadyCheckedOut.path}.`,
      {
        args: ["worktree", "add"],
        cwd: root,
        exitCode: null,
        stderr: "",
      },
    );
  }

  const dest = options.worktreePath
    ? path.resolve(options.worktreePath)
    : path.resolve(
        options.worktreeRoot ?? path.join(path.dirname(root), `.${path.basename(root)}-worktrees`),
        sanitizeBranchForPath(branch),
      );

  await mkdir(path.dirname(dest), { recursive: true });

  const localBranchExists = await refExists(root, `refs/heads/${branch}`);
  if (localBranchExists) {
    await runGit(["worktree", "add", dest, branch], { cwd: root });
  } else {
    const args = ["worktree", "add", "-b", branch, dest];
    if (options.baseRef) args.push(options.baseRef);
    await runGit(args, { cwd: root });
  }

  const destCanon = await canonicalPath(dest);
  const updated = await listWorktrees(root);
  for (const wt of updated) {
    if ((await canonicalPath(wt.path)) === destCanon) {
      return wt;
    }
  }

  throw new GitError(`Created worktree at ${dest}, but could not find it in worktree list.`, {
    args: ["worktree", "list", "--porcelain"],
    cwd: root,
    exitCode: null,
    stderr: "",
  });
}

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  options: RemoveWorktreeOptions = {},
): Promise<void> {
  const root = await getRepoRoot(repoPath);
  const worktrees = await listWorktrees(root);
  const targetCanon = await canonicalPath(worktreePath);

  let matched: WorktreeInfo | undefined;
  for (const wt of worktrees) {
    if ((await canonicalPath(wt.path)) === targetCanon) {
      matched = wt;
      break;
    }
  }

  if (matched?.isMain) {
    throw new GitError(`Refusing to remove the main worktree at ${matched.path}.`, {
      args: ["worktree", "remove"],
      cwd: root,
      exitCode: null,
      stderr: "",
    });
  }

  const args = ["worktree", "remove"];
  if (options.force) args.push("--force");
  args.push(matched?.path ?? path.resolve(worktreePath));

  await runGit(args, { cwd: root });
  await runGit(["worktree", "prune"], { cwd: root });

  if (options.deleteBranch && matched?.branch) {
    await runGit(["branch", options.force ? "-D" : "-d", matched.branch], { cwd: root });
  }
}
