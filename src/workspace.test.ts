import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  attributeTurnChanges,
  commitAll,
  createCheckpoint,
  createWorktree,
  diffBetweenCheckpoints,
  diffFromCheckpoint,
  getDefaultBranch,
  getDiff,
  getStatus,
  isBinaryFormat,
  isMainWorktree,
  listBranches,
  listCheckpoints,
  listWorktrees,
  parseUnifiedPatch,
  pruneCheckpoints,
  pushBranch,
  removeWorktree,
  restoreCheckpoint,
  runGit,
  sanitizeBranchForPath,
} from "./index.ts";

async function initTempRepo(): Promise<{ readonly root: string; readonly repo: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "git-workspace-test-"));
  const repo = path.join(root, "repo");
  await runGit(["init", "-b", "main", repo], { cwd: root });
  await runGit(["config", "user.name", "Test User"], { cwd: repo });
  await runGit(["config", "user.email", "test@example.com"], { cwd: repo });
  await runGit(["config", "commit.gpgsign", "false"], { cwd: repo });
  await writeFile(path.join(repo, "README.md"), "# Demo\nline 1\n", "utf8");
  await writeFile(path.join(repo, "app.ts"), "export const v = 1;\n", "utf8");
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Initial commit"], { cwd: repo });
  return { root, repo };
}

describe("@piyush-gambhir/git-workspace", () => {
  let root = "";
  let repo = "";

  before(async () => {
    ({ root, repo } = await initTempRepo());
  });

  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("sanitizes branch names and manages isolated worktrees safely", async () => {
    assert.equal(sanitizeBranchForPath("feat/VIN-42 fix"), "feat-VIN-42-fix");
    assert.equal(await isMainWorktree(repo, repo), true);

    const wtRoot = path.join(root, "worktrees");
    const wt = await createWorktree({
      repoPath: repo,
      branch: "feat/issue-42",
      worktreeRoot: wtRoot,
    });
    assert.equal(wt.branch, "feat/issue-42");
    assert.equal(wt.isMain, false);
    assert.equal(await isMainWorktree(repo, wt.path), false);

    // Reusing an existing linked worktree returns the same path cleanly.
    const reused = await createWorktree({
      repoPath: repo,
      branch: "feat/issue-42",
      worktreeRoot: wtRoot,
      reuseExisting: true,
    });
    assert.equal(reused.path, wt.path);

    const listed = await listWorktrees(repo);
    assert.equal(listed.length, 2);

    // Guardrail: refusing to delete the main checkout.
    await assert.rejects(() => removeWorktree(repo, repo), /Refusing to remove the main worktree/);

    await removeWorktree(repo, wt.path, { deleteBranch: true });
    assert.equal((await listWorktrees(repo)).length, 1);
  });

  it("parses NUL-safe working-tree status and computes tracked + untracked + binary diffs", async () => {
    const wt = await createWorktree({
      repoPath: repo,
      branch: "feat/diff-check",
      worktreeRoot: path.join(root, "worktrees"),
    });

    try {
      const clean = await getStatus(wt.path);
      assert.equal(clean.clean, true);
      assert.equal(clean.branch, "feat/diff-check");

      await writeFile(path.join(wt.path, "app.ts"), "export const v = 2;\nexport const ok = true;\n", "utf8");
      await writeFile(path.join(wt.path, "new file.txt"), "hello world\nsecond line\n", "utf8");
      await writeFile(path.join(wt.path, "blob.bin"), Buffer.from([0, 1, 2, 3, 255, 0]));

      const st = await getStatus(wt.path);
      assert.equal(st.clean, false);
      assert.ok(st.files.some((f) => f.path === "app.ts" && f.unstaged && !f.untracked));
      assert.ok(st.files.some((f) => f.path === "new file.txt" && f.untracked));

      const diff = await getDiff(wt.path, { includeUntracked: true });
      assert.equal(diff.truncated, false);

      const appDiff = diff.files.find((f) => f.path === "app.ts");
      assert.ok(appDiff);
      assert.equal(appDiff.status, "modified");
      assert.equal(appDiff.additions, 2);
      assert.equal(appDiff.deletions, 1);
      assert.match(appDiff.patch, /\+export const v = 2;/);

      const newDiff = diff.files.find((f) => f.path === "new file.txt");
      assert.ok(newDiff);
      assert.equal(newDiff.status, "untracked");
      assert.equal(newDiff.additions, 2);
      assert.match(newDiff.patch, /\+hello world/);

      const binDiff = diff.files.find((f) => f.path === "blob.bin");
      assert.ok(binDiff);
      assert.equal(binDiff.binary, true);
      assert.equal(binDiff.patch, "");
    } finally {
      await removeWorktree(repo, wt.path, { force: true, deleteBranch: true });
    }
  });

  it("snapshots, diffs, restores, and prunes checkpoints without polluting commit history", async () => {
    const wt = await createWorktree({
      repoPath: repo,
      branch: "feat/checkpoints",
      worktreeRoot: path.join(root, "worktrees"),
    });

    try {
      const headBefore = (await runGit(["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();

      // Pre-turn state: one modified tracked file + one pre-existing untracked file.
      await writeFile(path.join(wt.path, "app.ts"), "export const v = 10;\n", "utf8");
      await writeFile(path.join(wt.path, "notes.txt"), "before turn\n", "utf8");

      const cp1 = await createCheckpoint(wt.path, { label: "turn-1" });
      assert.equal(cp1.label, "turn-1");

      // Branch HEAD must not move when creating a checkpoint.
      const headAfter = (await runGit(["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();
      assert.equal(headAfter, headBefore);

      // Simulate a bad agent turn modifying files and adding a new untracked file.
      await writeFile(path.join(wt.path, "app.ts"), "export const v = 999; // broken\n", "utf8");
      await writeFile(path.join(wt.path, "garbage.ts"), "bad code\n", "utf8");

      const cpDiff = await diffFromCheckpoint(wt.path, cp1.id);
      assert.ok(cpDiff.files.some((f) => f.path === "app.ts" && f.status === "modified"));
      assert.ok(cpDiff.files.some((f) => f.path === "garbage.ts" && f.status === "untracked"));

      // Restore checkpoint: app.ts & notes.txt restored, garbage.ts deleted.
      await restoreCheckpoint(wt.path, cp1.id);
      assert.equal(await readFile(path.join(wt.path, "app.ts"), "utf8"), "export const v = 10;\n");
      assert.equal(await readFile(path.join(wt.path, "notes.txt"), "utf8"), "before turn\n");
      await assert.rejects(() => readFile(path.join(wt.path, "garbage.ts"), "utf8"));

      await createCheckpoint(wt.path, { label: "turn-2" });
      const listed = await listCheckpoints(wt.path);
      assert.equal(listed.length, 2);

      const pruned = await pruneCheckpoints(wt.path, { keepLast: 1 });
      assert.equal(pruned, 1);
      assert.equal((await listCheckpoints(wt.path)).length, 1);
    } finally {
      await removeWorktree(repo, wt.path, { force: true, deleteBranch: true });
    }
  });

  it("detects binary formats, parses unified hunks, diffs checkpoints, and attributes turn changes", async () => {
    assert.equal(isBinaryFormat("docs/report.pdf"), true);
    assert.equal(isBinaryFormat("assets/icon.png"), true);
    assert.equal(isBinaryFormat("assets/logo.svg"), false);

    const wt = await createWorktree({
      repoPath: repo,
      branch: "feat/enriched-diff",
      worktreeRoot: path.join(root, "worktrees"),
    });

    try {
      // Pre-existing dirty file before the turn starts.
      await writeFile(path.join(wt.path, "README.md"), "# Demo\nline 1\npre-existing edit\n", "utf8");
      const preTurn = await createCheckpoint(wt.path, { label: "pre-turn" });

      // Agent edits app.ts and writes a text-header PDF (should still be treated as binary!).
      await writeFile(path.join(wt.path, "app.ts"), "export const v = 42;\nexport const next = true;\n", "utf8");
      await writeFile(path.join(wt.path, "spec.pdf"), "%PDF-1.7\nfake text header\n", "utf8");
      const postTurn = await createCheckpoint(wt.path, { label: "post-turn" });

      const between = await diffBetweenCheckpoints(wt.path, preTurn.id, postTurn.id);
      const pdf = between.files.find((f) => f.path === "spec.pdf");
      assert.ok(pdf);
      assert.equal(pdf.binary, true);
      assert.equal(pdf.patch, "");

      const app = between.files.find((f) => f.path === "app.ts");
      assert.ok(app);
      const hunks = parseUnifiedPatch(app.patch);
      assert.equal(hunks.length, 1);
      assert.ok(hunks[0]?.lines.some((l) => l.type === "add" && l.content === "export const v = 42;" && l.newLineNumber === 1));
      assert.ok(hunks[0]?.lines.some((l) => l.type === "del" && l.content === "export const v = 1;" && l.oldLineNumber === 1));

      const attribution = await attributeTurnChanges(wt.path, preTurn.id);
      assert.ok(attribution.turnFiles.some((f) => f.path === "app.ts"));
      assert.ok(attribution.preExistingFiles.some((f) => f.path === "README.md"));
      assert.ok(!attribution.preExistingFiles.some((f) => f.path === "app.ts"));

      // Branch helpers & guardrails.
      assert.equal(await getDefaultBranch(wt.path), "main");
      const branches = await listBranches(wt.path);
      assert.ok(branches.some((b) => b.name === "feat/enriched-diff" && b.current));

      await assert.rejects(() => commitAll(repo, "blocked on main"), /Refusing to commitAll in the main worktree/);
      const commitOid = await commitAll(wt.path, "Commit inside linked worktree");
      assert.match(commitOid, /^[0-9a-f]{40}$/);

      await assert.rejects(
        () => pushBranch(repo, { forceWithLease: true }),
        /Refusing to force-push protected branch "main"/,
      );
    } finally {
      await removeWorktree(repo, wt.path, { force: true, deleteBranch: true });
    }
  });
});
