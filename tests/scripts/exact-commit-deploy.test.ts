import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile, mkdir, chmod, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..", "..");
const updateScript = join(repoRoot, "scripts", "update.sh");

function bashAvailable(): boolean {
  const probe = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" });
  return probe.status === 0 && (probe.stdout ?? "").includes("ok");
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function makeRepo(): Promise<{ dir: string; first: string; second: string }> {
  const dir = await mkdtemp(join(tmpdir(), "paws-a2-"));
  git(dir, "init");
  git(dir, "config", "user.email", "a2@test.local");
  git(dir, "config", "user.name", "A2 Test");
  await writeFile(join(dir, "README"), "one\n");
  git(dir, "add", "README");
  git(dir, "commit", "-m", "first");
  const first = git(dir, "rev-parse", "HEAD");
  await writeFile(join(dir, "README"), "two\n");
  git(dir, "add", "README");
  git(dir, "commit", "-m", "second");
  const second = git(dir, "rev-parse", "HEAD");
  // Mimic a remote so fetch works against itself.
  git(dir, "checkout", "-B", "main");
  git(dir, "remote", "add", "origin", dir);
  return { dir, first, second };
}

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe.skipIf(!bashAvailable())("exact-commit deploy gate", () => {
  it("refuses to run without a full EXPECTED_SHA", async () => {
    const { dir } = await makeRepo();
    dirs.push(dir);
    await mkdir(join(dir, "scripts"), { recursive: true });
    await copyFile(updateScript, join(dir, "scripts", "update.sh"));
    await chmod(join(dir, "scripts", "update.sh"), 0o755);
    const result = spawnSync("bash", ["scripts/update.sh"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, DRY_RUN: "1", DEPLOY_LOCK_FILE: join(dir, "deploy.lock") },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toMatch(/EXPECTED_SHA must be a full 40-char/i);
  });

  it("checks out the approved SHA even when main has moved ahead", async () => {
    const { dir, first, second } = await makeRepo();
    dirs.push(dir);
    await mkdir(join(dir, "scripts"), { recursive: true });
    await copyFile(updateScript, join(dir, "scripts", "update.sh"));
    await chmod(join(dir, "scripts", "update.sh"), 0o755);
    // Leave HEAD on the newer commit; deploy the older verified SHA.
    expect(git(dir, "rev-parse", "HEAD")).toBe(second);
    const result = spawnSync("bash", ["scripts/update.sh"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        EXPECTED_SHA: first,
        DRY_RUN: "1",
        DEPLOY_LOCK_FILE: join(dir, "deploy.lock"),
      },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(git(dir, "rev-parse", "HEAD")).toBe(first);
    expect(result.stdout).toContain(`DEPLOYED_SHA=${first}`);
  });

  it("rejects an unknown SHA before changing HEAD", async () => {
    const { dir, second } = await makeRepo();
    dirs.push(dir);
    await mkdir(join(dir, "scripts"), { recursive: true });
    await copyFile(updateScript, join(dir, "scripts", "update.sh"));
    await chmod(join(dir, "scripts", "update.sh"), 0o755);
    const fake = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const result = spawnSync("bash", ["scripts/update.sh"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        EXPECTED_SHA: fake,
        DRY_RUN: "1",
        DEPLOY_LOCK_FILE: join(dir, "deploy.lock"),
      },
    });
    expect(result.status).not.toBe(0);
    expect(git(dir, "rev-parse", "HEAD")).toBe(second);
    expect(result.stderr + result.stdout).toMatch(/not available after fetch/i);
  });
});
