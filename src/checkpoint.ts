import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GitError, getRepoRoot, resolveRef, runGit } from "./exec.ts";
import { getDiff, getDiffBetweenRefs, type DiffFile, type WorkspaceDiff } from "./diff.ts";

const DEFAULT_NAMESPACE = "refs/git-workspace/checkpoints";

export interface CheckpointInfo {
  readonly id: string;
  readonly ref: string;
  readonly commitOid: string;
  readonly treeOid: string;
  readonly createdAt: string;
  readonly label?: string;
}

export interface CreateCheckpointOptions {
  /** Optional human-readable label stored in the checkpoint commit message. */
  readonly label?: string;
  /** Optional custom ID (defaults to a generated sortable timestamp + UUID suffix). */
  readonly id?: string;
  /** Optional git ref namespace prefix (defaults to `refs/git-workspace/checkpoints`). */
  readonly namespace?: string;
}

export interface CheckpointNamespaceOptions {
  readonly namespace?: string;
}

function refFor(id: string, namespace = DEFAULT_NAMESPACE): string {
  const cleanNs = namespace.replace(/\/+$/u, "");
  const cleanId = id.replace(/[^A-Za-z0-9._-]+/gu, "-");
  return `${cleanNs}/${cleanId}`;
}

function makeCheckpointId(): string {
  const stamp = new Date().toISOString().replace(/[-:.]/gu, "").replace("T", "-").replace("Z", "");
  return `${stamp}-${randomUUID().slice(0, 8)}`;
}

/**
 * Snapshots the entire working tree (tracked + untracked non-ignored files) into a private
 * git ref using a temporary GIT_INDEX_FILE, leaving the real index, branch history, and stash untouched.
 */
export async function createCheckpoint(
  cwd: string,
  options: CreateCheckpointOptions = {},
): Promise<CheckpointInfo> {
  const root = await getRepoRoot(cwd);
  const id = options.id ?? makeCheckpointId();
  const ref = refFor(id, options.namespace);
  const tempIndex = path.join(os.tmpdir(), `git-workspace-idx-${randomUUID()}`);

  try {
    const env = {
      GIT_INDEX_FILE: tempIndex,
      GIT_AUTHOR_NAME: "git-workspace",
      GIT_AUTHOR_EMAIL: "checkpoint@git-workspace.local",
      GIT_COMMITTER_NAME: "git-workspace",
      GIT_COMMITTER_EMAIL: "checkpoint@git-workspace.local",
    };

    const headOid = await resolveRef(root, "HEAD");
    if (headOid) {
      await runGit(["read-tree", headOid], { cwd: root, env });
    } else {
      await runGit(["read-tree", "--empty"], { cwd: root, env });
    }

    await runGit(["add", "-A"], { cwd: root, env });
    const treeOid = (await runGit(["write-tree"], { cwd: root, env })).stdout.trim();

    const message = options.label ? `checkpoint: ${options.label}` : `checkpoint: ${id}`;
    const commitArgs = ["commit-tree", treeOid, "-m", message];
    if (headOid) commitArgs.push("-p", headOid);

    const commitOid = (await runGit(commitArgs, { cwd: root, env })).stdout.trim();
    await runGit(["update-ref", ref, commitOid], { cwd: root });

    return {
      id,
      ref,
      commitOid,
      treeOid,
      createdAt: new Date().toISOString(),
      ...(options.label ? { label: options.label } : {}),
    };
  } finally {
    await rm(tempIndex, { force: true }).catch(() => {});
  }
}

export async function listCheckpoints(
  cwd: string,
  options: CheckpointNamespaceOptions = {},
): Promise<CheckpointInfo[]> {
  const root = await getRepoRoot(cwd);
  const ns = (options.namespace ?? DEFAULT_NAMESPACE).replace(/\/+$/u, "");
  const format = "%(refname)%00%(objectname)%00%(tree)%00%(committerdate:iso-strict)%00%(subject)";
  const res = await runGit(
    ["for-each-ref", "--sort=-committerdate", `--format=${format}`, ns],
    { cwd: root },
  );

  const out: CheckpointInfo[] = [];
  for (const line of res.stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const [ref, commitOid, treeOid, createdAt, subject = ""] = line.split("\0");
    if (!ref || !commitOid || !treeOid) continue;
    const id = ref.startsWith(`${ns}/`) ? ref.slice(ns.length + 1) : ref;
    const label = subject.startsWith("checkpoint: ")
      ? subject.slice("checkpoint: ".length)
      : subject || undefined;
    out.push({
      id,
      ref,
      commitOid,
      treeOid,
      createdAt: createdAt ?? "",
      ...(label && label !== id ? { label } : {}),
    });
  }
  return out;
}

/**
 * Computes a structured diff from a saved checkpoint to the current working tree (including untracked files).
 */
export async function diffFromCheckpoint(
  cwd: string,
  checkpointId: string,
  options: CheckpointNamespaceOptions & { readonly contextLines?: number } = {},
): Promise<WorkspaceDiff> {
  const ref = refFor(checkpointId, options.namespace);
  const oid = await resolveRef(cwd, ref);
  if (!oid) {
    throw new GitError(`Checkpoint "${checkpointId}" not found (${ref}).`, {
      args: ["rev-parse", ref],
      cwd,
      exitCode: 1,
      stderr: "",
    });
  }
  return getDiff(cwd, {
    baseRef: oid,
    includeUntracked: true,
    ...(options.contextLines !== undefined ? { contextLines: options.contextLines } : {}),
  });
}

/**
 * Computes a structured diff between two saved checkpoints without touching the working tree.
 */
export async function diffBetweenCheckpoints(
  cwd: string,
  fromCheckpointId: string,
  toCheckpointId: string,
  options: CheckpointNamespaceOptions & { readonly contextLines?: number } = {},
): Promise<WorkspaceDiff> {
  const fromRef = refFor(fromCheckpointId, options.namespace);
  const toRef = refFor(toCheckpointId, options.namespace);
  const [fromOid, toOid] = await Promise.all([resolveRef(cwd, fromRef), resolveRef(cwd, toRef)]);
  if (!fromOid) {
    throw new GitError(`Checkpoint "${fromCheckpointId}" not found (${fromRef}).`, {
      args: ["rev-parse", fromRef],
      cwd,
      exitCode: 1,
      stderr: "",
    });
  }
  if (!toOid) {
    throw new GitError(`Checkpoint "${toCheckpointId}" not found (${toRef}).`, {
      args: ["rev-parse", toRef],
      cwd,
      exitCode: 1,
      stderr: "",
    });
  }
  return getDiffBetweenRefs(cwd, fromOid, toOid, {
    ...(options.contextLines !== undefined ? { contextLines: options.contextLines } : {}),
  });
}

export interface TurnChangeAttribution {
  /** Files modified or added during the turn (since `preTurnCheckpointId`). */
  readonly turnFiles: ReadonlyArray<DiffFile>;
  /** Files already dirty before the turn started and untouched during the turn. */
  readonly preExistingFiles: ReadonlyArray<DiffFile>;
}

/**
 * Splits current workspace changes (against HEAD) into files touched during a turn vs. files
 * that were already dirty before `preTurnCheckpointId` was captured.
 */
export async function attributeTurnChanges(
  cwd: string,
  preTurnCheckpointId: string,
  options: CheckpointNamespaceOptions & { readonly postTurnCheckpointId?: string } = {},
): Promise<TurnChangeAttribution> {
  const [overall, turnDiff] = await Promise.all([
    getDiff(cwd, { includeUntracked: true }),
    options.postTurnCheckpointId
      ? diffBetweenCheckpoints(cwd, preTurnCheckpointId, options.postTurnCheckpointId, options)
      : diffFromCheckpoint(cwd, preTurnCheckpointId, options),
  ]);

  const turnPaths = new Set<string>();
  for (const f of turnDiff.files) {
    turnPaths.add(f.path);
    if (f.oldPath) turnPaths.add(f.oldPath);
  }

  const preExistingFiles = overall.files.filter(
    (f) => !turnPaths.has(f.path) && (!f.oldPath || !turnPaths.has(f.oldPath)),
  );

  return {
    turnFiles: turnDiff.files,
    preExistingFiles,
  };
}

/**
 * Restores the working tree to the exact state captured by `checkpointId`, including removing
 * untracked non-ignored files created after the checkpoint, without altering branch commits.
 */
export async function restoreCheckpoint(
  cwd: string,
  checkpointId: string,
  options: CheckpointNamespaceOptions = {},
): Promise<void> {
  const root = await getRepoRoot(cwd);
  const ref = refFor(checkpointId, options.namespace);
  const commitOid = await resolveRef(root, ref);
  if (!commitOid) {
    throw new GitError(`Checkpoint "${checkpointId}" not found (${ref}).`, {
      args: ["rev-parse", ref],
      cwd: root,
      exitCode: 1,
      stderr: "",
    });
  }

  const headOid = await resolveRef(root, "HEAD");

  // 1. Capture files present in the checkpoint tree.
  const treeFilesRes = await runGit(["ls-tree", "-r", "--name-only", "-z", commitOid], { cwd: root });
  const checkpointFiles = new Set(treeFilesRes.stdout.split("\0").filter(Boolean));

  // 2. Remove any untracked non-ignored files that did not exist in the checkpoint.
  const untrackedRes = await runGit(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: root });
  for (const rel of untrackedRes.stdout.split("\0").filter(Boolean)) {
    if (!checkpointFiles.has(rel)) {
      await rm(path.join(root, rel), { recursive: true, force: true });
    }
  }

  // 3. Reset the working tree and index to the checkpoint tree.
  await runGit(["read-tree", "--reset", "-u", commitOid], { cwd: root });

  // 4. Re-align the index with HEAD (mixed reset) so working-tree changes since HEAD stay unstaged
  //    rather than appearing artificially staged after restore.
  if (headOid) {
    await runGit(["reset", "--mixed", "--quiet", headOid], { cwd: root });
  }
}

export async function deleteCheckpoint(
  cwd: string,
  checkpointId: string,
  options: CheckpointNamespaceOptions = {},
): Promise<void> {
  const root = await getRepoRoot(cwd);
  const ref = refFor(checkpointId, options.namespace);
  await runGit(["update-ref", "-d", ref], { cwd: root });
}

export async function pruneCheckpoints(
  cwd: string,
  options: CheckpointNamespaceOptions & { readonly keepLast: number },
): Promise<number> {
  const all = await listCheckpoints(cwd, options);
  const toDelete = all.slice(Math.max(0, options.keepLast));
  for (const cp of toDelete) {
    await deleteCheckpoint(cwd, cp.id, options);
  }
  return toDelete.length;
}
