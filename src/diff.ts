import { isBinaryFormat } from "./binary.ts";
import { resolveRef, runGit } from "./exec.ts";

export type DiffFileStatus = "added" | "modified" | "deleted" | "renamed" | "copied" | "untracked";

export interface DiffFile {
  readonly path: string;
  readonly oldPath?: string;
  readonly status: DiffFileStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
  readonly patch: string;
}

export interface WorkspaceDiff {
  readonly baseRef: string | null;
  readonly files: ReadonlyArray<DiffFile>;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
  readonly truncated: boolean;
}

export interface GetDiffOptions {
  /** Base ref to diff against (defaults to HEAD when present). */
  readonly baseRef?: string;
  /** If true and baseRef is provided, diff from `git merge-base baseRef HEAD` instead of baseRef tip. */
  readonly useMergeBase?: boolean;
  /** Diff only staged index changes against baseRef/HEAD. */
  readonly staged?: boolean;
  /** Include untracked non-ignored files as added patches (defaults to true unless staged is true). */
  readonly includeUntracked?: boolean;
  /** Context lines around each hunk (defaults to 3). */
  readonly contextLines?: number;
  /** Maximum total bytes across all patches before truncating remaining patches (defaults to 2 MiB). */
  readonly maxPatchBytes?: number;
}

function mapStatusCode(code: string): DiffFileStatus {
  const c = code[0] ?? "M";
  if (c === "A") return "added";
  if (c === "D") return "deleted";
  if (c === "R") return "renamed";
  if (c === "C") return "copied";
  return "modified";
}

interface TrackedMeta {
  readonly path: string;
  readonly oldPath?: string;
  readonly status: DiffFileStatus;
}

function parseNameStatusZ(stdout: string): TrackedMeta[] {
  const parts = stdout.split("\0");
  const out: TrackedMeta[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!code) continue;
    const status = mapStatusCode(code);
    if (status === "renamed" || status === "copied") {
      const oldPath = parts[i + 1] ?? "";
      const newPath = parts[i + 2] ?? "";
      i += 2;
      if (newPath) out.push({ path: newPath, ...(oldPath ? { oldPath } : {}), status });
    } else {
      const filePath = parts[i + 1] ?? "";
      i += 1;
      if (filePath) out.push({ path: filePath, status });
    }
  }
  return out;
}

interface NumstatEntry {
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

function parseNumstatZ(stdout: string): Map<string, NumstatEntry> {
  const parts = stdout.split("\0");
  const map = new Map<string, NumstatEntry>();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const tab1 = entry.indexOf("\t");
    if (tab1 < 0) continue;
    const tab2 = entry.indexOf("\t", tab1 + 1);
    if (tab2 < 0) continue;
    const addStr = entry.slice(0, tab1);
    const delStr = entry.slice(tab1 + 1, tab2);
    let filePath = entry.slice(tab2 + 1);
    if (filePath === "") {
      // Rename format under -z: "<add>\t<del>\t\0<old>\0<new>\0"
      const newPath = parts[i + 2] ?? "";
      i += 2;
      filePath = newPath;
    }
    const binary = addStr === "-" || delStr === "-";
    if (filePath) {
      map.set(filePath, {
        additions: binary ? 0 : Number(addStr) || 0,
        deletions: binary ? 0 : Number(delStr) || 0,
        binary,
      });
    }
  }
  return map;
}

export async function getDiff(cwd: string, options: GetDiffOptions = {}): Promise<WorkspaceDiff> {
  const contextLines = options.contextLines ?? 3;
  const maxPatchBytes = options.maxPatchBytes ?? 2 * 1024 * 1024;
  const includeUntracked = options.includeUntracked ?? !options.staged;

  let resolvedBase: string | null = null;
  if (options.baseRef) {
    if (options.useMergeBase) {
      const mb = await runGit(["merge-base", options.baseRef, "HEAD"], {
        cwd,
        allowExitCodes: [0, 1],
      });
      resolvedBase = mb.exitCode === 0 ? mb.stdout.trim() : options.baseRef;
    } else {
      resolvedBase = options.baseRef;
    }
  } else {
    const head = await resolveRef(cwd, "HEAD");
    resolvedBase = head ? "HEAD" : null;
  }

  const diffBaseArgs: string[] = ["diff", "--no-color", "--no-ext-diff", "-M"];
  if (options.staged) diffBaseArgs.push("--cached");
  if (resolvedBase) diffBaseArgs.push(resolvedBase);

  const [nameStatusRes, numstatRes] = await Promise.all([
    runGit([...diffBaseArgs, "--name-status", "-z"], { cwd }),
    runGit([...diffBaseArgs, "--numstat", "-z"], { cwd }),
  ]);

  const metas = parseNameStatusZ(nameStatusRes.stdout);
  const stats = parseNumstatZ(numstatRes.stdout);

  const files: DiffFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let usedBytes = 0;
  let truncated = false;

  for (const meta of metas) {
    const st = stats.get(meta.path) ?? { additions: 0, deletions: 0, binary: false };
    const binary = st.binary || isBinaryFormat(meta.path);
    const additions = binary ? 0 : st.additions;
    const deletions = binary ? 0 : st.deletions;
    totalAdditions += additions;
    totalDeletions += deletions;

    let patch = "";
    if (!binary && !truncated) {
      const pathspecs = meta.oldPath ? [meta.oldPath, meta.path] : [meta.path];
      const patchRes = await runGit(
        [...diffBaseArgs, `-U${contextLines}`, "--", ...pathspecs],
        { cwd },
      );
      const bytes = Buffer.byteLength(patchRes.stdout, "utf8");
      if (usedBytes + bytes > maxPatchBytes) {
        truncated = true;
      } else {
        patch = patchRes.stdout;
        usedBytes += bytes;
      }
    }

    files.push({
      path: meta.path,
      ...(meta.oldPath ? { oldPath: meta.oldPath } : {}),
      status: meta.status,
      additions,
      deletions,
      binary,
      patch,
    });
  }

  if (includeUntracked) {
    const untrackedRes = await runGit(["ls-files", "--others", "--exclude-standard", "-z"], { cwd });
    const untrackedPaths = untrackedRes.stdout.split("\0").filter(Boolean);

    for (const filePath of untrackedPaths) {
      const knownBinary = isBinaryFormat(filePath);
      const parsed = knownBinary
        ? { additions: 0, deletions: 0, binary: true }
        : (() => undefined)();
      const numStats =
        parsed ??
        (await (async () => {
          const numRes = await runGit(
            ["diff", "--no-index", "--no-color", "--numstat", "-z", "--", "/dev/null", filePath],
            { cwd, allowExitCodes: [0, 1] },
          );
          return (
            [...parseNumstatZ(numRes.stdout).values()][0] ?? {
              additions: 0,
              deletions: 0,
              binary: false,
            }
          );
        })());

      const binary = numStats.binary || knownBinary;
      const additions = binary ? 0 : numStats.additions;
      const deletions = binary ? 0 : numStats.deletions;
      totalAdditions += additions;
      totalDeletions += deletions;

      let patch = "";
      if (!binary && !truncated) {
        const patchRes = await runGit(
          ["diff", "--no-index", "--no-color", `-U${contextLines}`, "--", "/dev/null", filePath],
          { cwd, allowExitCodes: [0, 1] },
        );
        const bytes = Buffer.byteLength(patchRes.stdout, "utf8");
        if (usedBytes + bytes > maxPatchBytes) {
          truncated = true;
        } else {
          patch = patchRes.stdout;
          usedBytes += bytes;
        }
      }

      files.push({
        path: filePath,
        status: "untracked",
        additions,
        deletions,
        binary,
        patch,
      });
    }
  }

  return {
    baseRef: resolvedBase,
    files,
    totalAdditions,
    totalDeletions,
    truncated,
  };
}

/**
 * Computes a structured diff between two git refs/commits/trees without mutating the working tree.
 */
export async function getDiffBetweenRefs(
  cwd: string,
  fromRef: string,
  toRef: string,
  options: { readonly contextLines?: number; readonly maxPatchBytes?: number } = {},
): Promise<WorkspaceDiff> {
  const contextLines = options.contextLines ?? 3;
  const maxPatchBytes = options.maxPatchBytes ?? 2 * 1024 * 1024;
  const baseArgs = ["diff", "--no-color", "--no-ext-diff", "-M", fromRef, toRef];

  const [nameStatusRes, numstatRes] = await Promise.all([
    runGit([...baseArgs, "--name-status", "-z"], { cwd }),
    runGit([...baseArgs, "--numstat", "-z"], { cwd }),
  ]);

  const metas = parseNameStatusZ(nameStatusRes.stdout);
  const stats = parseNumstatZ(numstatRes.stdout);
  const files: DiffFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let usedBytes = 0;
  let truncated = false;

  for (const meta of metas) {
    const st = stats.get(meta.path) ?? { additions: 0, deletions: 0, binary: false };
    const binary = st.binary || isBinaryFormat(meta.path);
    const additions = binary ? 0 : st.additions;
    const deletions = binary ? 0 : st.deletions;
    totalAdditions += additions;
    totalDeletions += deletions;

    let patch = "";
    if (!binary && !truncated) {
      const pathspecs = meta.oldPath ? [meta.oldPath, meta.path] : [meta.path];
      const patchRes = await runGit([...baseArgs, `-U${contextLines}`, "--", ...pathspecs], { cwd });
      const bytes = Buffer.byteLength(patchRes.stdout, "utf8");
      if (usedBytes + bytes > maxPatchBytes) {
        truncated = true;
      } else {
        patch = patchRes.stdout;
        usedBytes += bytes;
      }
    }

    files.push({
      path: meta.path,
      ...(meta.oldPath ? { oldPath: meta.oldPath } : {}),
      status: meta.status,
      additions,
      deletions,
      binary,
      patch,
    });
  }

  return {
    baseRef: fromRef,
    files,
    totalAdditions,
    totalDeletions,
    truncated,
  };
}
