import { GitError, getRepoRoot, refExists, runGit } from "./exec.ts";
import { isMainWorktree } from "./worktree.ts";

export interface BranchInfo {
  readonly name: string;
  readonly current: boolean;
  readonly upstream: string | null;
  readonly headOid: string;
  readonly subject: string;
}

export interface CommitAllOptions {
  /** Allow committing inside the primary checkout (defaults to false as a safety guardrail). */
  readonly allowMainWorktree?: boolean;
}

export interface PushBranchOptions {
  readonly remote?: string;
  readonly setUpstream?: boolean;
  readonly forceWithLease?: boolean;
  /** Allow force-pushing protected branches like main/master (defaults to false). */
  readonly allowProtectedBranch?: boolean;
}

const PROTECTED_BRANCHES = new Set(["main", "master"]);

export async function getDefaultBranch(cwd: string): Promise<string> {
  const sym = await runGit(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
    cwd,
    allowExitCodes: [0, 1],
  });
  if (sym.exitCode === 0) {
    const trimmed = sym.stdout.trim();
    if (trimmed.startsWith("origin/")) return trimmed.slice("origin/".length);
    if (trimmed) return trimmed;
  }

  for (const candidate of ["main", "master"]) {
    if (await refExists(cwd, `refs/heads/${candidate}`)) return candidate;
  }

  const head = await runGit(["branch", "--show-current"], { cwd });
  return head.stdout.trim() || "main";
}

export async function listBranches(cwd: string): Promise<BranchInfo[]> {
  const format = "%(HEAD)%00%(refname:short)%00%(upstream:short)%00%(objectname)%00%(subject)";
  const res = await runGit(
    ["for-each-ref", "--sort=-committerdate", `--format=${format}`, "refs/heads"],
    { cwd },
  );
  const out: BranchInfo[] = [];
  for (const line of res.stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const [headMark, name, upstream, headOid, subject = ""] = line.split("\0");
    if (!name || !headOid) continue;
    out.push({
      name,
      current: headMark === "*",
      upstream: upstream || null,
      headOid,
      subject,
    });
  }
  return out;
}

export async function commitAll(
  cwd: string,
  message: string,
  options: CommitAllOptions = {},
): Promise<string> {
  const trimmed = message.trim();
  if (!trimmed) {
    throw new GitError("Commit message must not be empty.", {
      args: ["commit"],
      cwd,
      exitCode: null,
      stderr: "",
    });
  }
  const root = await getRepoRoot(cwd);
  if (!options.allowMainWorktree && (await isMainWorktree(root, root))) {
    throw new GitError("Refusing to commitAll in the main worktree without allowMainWorktree: true.", {
      args: ["commit"],
      cwd: root,
      exitCode: null,
      stderr: "",
    });
  }

  await runGit(["add", "-A"], { cwd: root });
  await runGit(["commit", "-m", trimmed], { cwd: root });
  const oid = await runGit(["rev-parse", "HEAD"], { cwd: root });
  return oid.stdout.trim();
}

export async function pushBranch(cwd: string, options: PushBranchOptions = {}): Promise<string> {
  const root = await getRepoRoot(cwd);
  const branchRes = await runGit(["branch", "--show-current"], { cwd: root });
  const branch = branchRes.stdout.trim();
  if (!branch) {
    throw new GitError("Cannot push from a detached HEAD.", {
      args: ["push"],
      cwd: root,
      exitCode: null,
      stderr: "",
    });
  }

  if (options.forceWithLease && PROTECTED_BRANCHES.has(branch) && !options.allowProtectedBranch) {
    throw new GitError(`Refusing to force-push protected branch "${branch}".`, {
      args: ["push", "--force-with-lease"],
      cwd: root,
      exitCode: null,
      stderr: "",
    });
  }

  const remote = options.remote ?? "origin";
  const args = ["push"];
  if (options.setUpstream ?? true) args.push("-u");
  if (options.forceWithLease) args.push("--force-with-lease");
  args.push(remote, branch);

  await runGit(args, { cwd: root });
  return branch;
}
