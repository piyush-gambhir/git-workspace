import { runGit } from "./exec.ts";

export interface StatusFile {
  readonly path: string;
  readonly originalPath?: string;
  readonly indexStatus: string;
  readonly worktreeStatus: string;
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly untracked: boolean;
  readonly conflicted: boolean;
}

export interface WorkspaceStatus {
  readonly branch: string | null;
  readonly headOid: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly detached: boolean;
  readonly clean: boolean;
  readonly files: ReadonlyArray<StatusFile>;
}

export async function getStatus(cwd: string): Promise<WorkspaceStatus> {
  const res = await runGit(["status", "--porcelain=v2", "--branch", "-z"], { cwd });
  const records = res.stdout.split("\0");

  let branch: string | null = null;
  let headOid: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let detached = false;
  const files: StatusFile[] = [];

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;

    if (rec.startsWith("# branch.oid ")) {
      const val = rec.slice("# branch.oid ".length).trim();
      headOid = val === "(initial)" ? null : val;
    } else if (rec.startsWith("# branch.head ")) {
      const val = rec.slice("# branch.head ".length).trim();
      if (val === "(detached)") {
        detached = true;
        branch = null;
      } else {
        branch = val;
      }
    } else if (rec.startsWith("# branch.upstream ")) {
      upstream = rec.slice("# branch.upstream ".length).trim() || null;
    } else if (rec.startsWith("# branch.ab ")) {
      const match = /\+(\d+)\s+-(\d+)/u.exec(rec);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (rec.startsWith("1 ")) {
      // Ordinary changed entry: 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const parts = rec.split(" ");
      const xy = parts[1] ?? "..";
      const filePath = parts.slice(8).join(" ");
      const indexStatus = xy[0] ?? ".";
      const worktreeStatus = xy[1] ?? ".";
      files.push({
        path: filePath,
        indexStatus,
        worktreeStatus,
        staged: indexStatus !== ".",
        unstaged: worktreeStatus !== ".",
        untracked: false,
        conflicted: false,
      });
    } else if (rec.startsWith("2 ")) {
      // Renamed or copied entry: 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
      const parts = rec.split(" ");
      const xy = parts[1] ?? "..";
      const filePath = parts.slice(9).join(" ");
      const originalPath = records[i + 1] ?? "";
      i++;
      const indexStatus = xy[0] ?? ".";
      const worktreeStatus = xy[1] ?? ".";
      files.push({
        path: filePath,
        ...(originalPath ? { originalPath } : {}),
        indexStatus,
        worktreeStatus,
        staged: indexStatus !== ".",
        unstaged: worktreeStatus !== ".",
        untracked: false,
        conflicted: false,
      });
    } else if (rec.startsWith("u ")) {
      // Unmerged entry: u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const parts = rec.split(" ");
      const xy = parts[1] ?? "UU";
      const filePath = parts.slice(10).join(" ");
      files.push({
        path: filePath,
        indexStatus: xy[0] ?? "U",
        worktreeStatus: xy[1] ?? "U",
        staged: true,
        unstaged: true,
        untracked: false,
        conflicted: true,
      });
    } else if (rec.startsWith("? ")) {
      const filePath = rec.slice(2);
      files.push({
        path: filePath,
        indexStatus: "?",
        worktreeStatus: "?",
        staged: false,
        unstaged: true,
        untracked: true,
        conflicted: false,
      });
    }
  }

  return {
    branch,
    headOid,
    upstream,
    ahead,
    behind,
    detached,
    clean: files.length === 0,
    files,
  };
}
