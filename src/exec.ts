import { execFile } from "node:child_process";
import path from "node:path";

export interface GitCommandOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly allowExitCodes?: ReadonlyArray<number>;
  readonly maxBuffer?: number;
  readonly timeoutMs?: number;
}

export interface GitCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export class GitError extends Error {
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(
    message: string,
    details: {
      readonly args: ReadonlyArray<string>;
      readonly cwd: string;
      readonly exitCode: number | null;
      readonly stderr: string;
    },
  ) {
    super(message);
    this.name = "GitError";
    this.args = details.args;
    this.cwd = details.cwd;
    this.exitCode = details.exitCode;
    this.stderr = details.stderr;
  }
}

export function runGit(
  args: ReadonlyArray<string>,
  options: GitCommandOptions,
): Promise<GitCommandResult> {
  const allowed = new Set(options.allowExitCodes ?? [0]);
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      {
        cwd: options.cwd,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
        timeout: options.timeoutMs ?? 60_000,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, exitCode: 0 });
          return;
        }
        const code =
          typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number"
            ? ((error as unknown as { code: number }).code)
            : null;
        if (code !== null && allowed.has(code)) {
          resolve({ stdout, stderr, exitCode: code });
          return;
        }
        const detail = stderr.trim() || error.message;
        reject(
          new GitError(`git ${args.join(" ")} failed: ${detail}`, {
            args,
            cwd: options.cwd,
            exitCode: code,
            stderr,
          }),
        );
      },
    );
  });
}

export async function getRepoRoot(cwd: string): Promise<string> {
  const res = await runGit(["rev-parse", "--show-toplevel"], { cwd });
  return path.resolve(res.stdout.trim());
}

export async function getGitCommonDir(cwd: string): Promise<string> {
  const res = await runGit(["rev-parse", "--git-common-dir"], { cwd });
  return path.resolve(cwd, res.stdout.trim());
}

export async function resolveRef(cwd: string, ref: string): Promise<string | null> {
  const res = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    cwd,
    allowExitCodes: [0, 1],
  });
  return res.exitCode === 0 ? res.stdout.trim() : null;
}

export async function refExists(cwd: string, fullRef: string): Promise<boolean> {
  const res = await runGit(["show-ref", "--verify", "--quiet", fullRef], {
    cwd,
    allowExitCodes: [0, 1],
  });
  return res.exitCode === 0;
}
