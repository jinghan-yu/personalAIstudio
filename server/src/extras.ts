import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Request, Response } from "express";
import { cliEnv, dataDir } from "./config";
import { projectDirectory, workspacePath } from "./files";
import { EngineId, HttpError } from "./types";
import { hasWebPushSubscriptions, sendWebPushToUser } from "./webpush";

export interface UserPrefs {
  barkUrl?: string;
  notifyOnDone?: boolean;
  followedProjects?: string[];
  hiddenProjects?: string[];
  projectAliases?: Record<string, string>;
}

const prefsFile = path.join(dataDir, "prefs.json");

function readAllPrefs(): Record<string, UserPrefs> {
  if (!existsSync(prefsFile)) return {};
  try {
    return JSON.parse(readFileSync(prefsFile, "utf8")) as Record<string, UserPrefs>;
  } catch {
    return {};
  }
}

function writeAllPrefs(data: Record<string, UserPrefs>) {
  const tmp = `${prefsFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, prefsFile);
}

function replacePathPrefix(candidate: string, oldPath: string, newPath: string): string {
  if (candidate === oldPath) return newPath;
  const prefix = oldPath.endsWith(path.sep) ? oldPath : oldPath + path.sep;
  if (candidate.startsWith(prefix)) {
    return newPath + candidate.slice(oldPath.length);
  }
  return candidate;
}

function isSameOrInsidePath(base: string, candidate: string): boolean {
  if (candidate === base) return true;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return candidate.startsWith(prefix);
}

export function setUserProjectAlias(username: string, projectPath: string, alias: string | undefined) {
  if (!username || !projectPath) return;
  const all = readAllPrefs();
  const prev = all[username] ?? {};
  const nextAliases: Record<string, string> = { ...(prev.projectAliases ?? {}) };
  const clean = alias?.trim();
  if (clean) nextAliases[projectPath] = clean;
  else delete nextAliases[projectPath];
  all[username] = { ...prev, projectAliases: nextAliases };
  writeAllPrefs(all);
}

export function hideUserProject(username: string, projectPath: string) {
  if (!username || !projectPath) return;
  const all = readAllPrefs();
  const prev = all[username] ?? {};
  const followed = (prev.followedProjects ?? []).filter((p) => !isSameOrInsidePath(projectPath, p));
  const hidden = Array.from(new Set([...(prev.hiddenProjects ?? []), projectPath])).slice(0, 500);
  const nextAliases: Record<string, string> = {};
  for (const [k, v] of Object.entries(prev.projectAliases ?? {})) {
    if (!isSameOrInsidePath(projectPath, k)) nextAliases[k] = v;
  }
  all[username] = {
    ...prev,
    followedProjects: followed,
    hiddenProjects: hidden,
    projectAliases: nextAliases,
  };
  writeAllPrefs(all);
}

export function unhideUserProject(username: string, projectPath: string, follow = false) {
  if (!username || !projectPath) return;
  const all = readAllPrefs();
  const prev = all[username] ?? {};
  const prevHidden = prev.hiddenProjects ?? [];
  const nextHidden = prevHidden.filter((p) => p !== projectPath);
  const prevFollowed = prev.followedProjects ?? [];
  const nextFollowed = follow
    ? Array.from(new Set([...prevFollowed, projectPath])).slice(0, 200)
    : prevFollowed;
  if (nextHidden.length === prevHidden.length && nextFollowed.length === prevFollowed.length) return;
  all[username] = {
    ...prev,
    hiddenProjects: nextHidden,
    followedProjects: nextFollowed,
  };
  writeAllPrefs(all);
}

export function migrateProjectPrefsAllUsers(oldPath: string, newPath: string) {
  if (!oldPath || !newPath || oldPath === newPath) return;
  const all = readAllPrefs();
  let changed = false;
  for (const [username, prev] of Object.entries(all)) {
    let userChanged = false;
    let followed = prev.followedProjects;
    if (Array.isArray(followed)) {
      const mapped = Array.from(new Set(followed.map((p) => replacePathPrefix(p, oldPath, newPath))));
      if (mapped.length !== followed.length || mapped.some((p, i) => p !== followed![i])) {
        followed = mapped;
        userChanged = true;
      }
    }
    let hidden = prev.hiddenProjects;
    if (Array.isArray(hidden)) {
      const mapped = Array.from(new Set(hidden.map((p) => replacePathPrefix(p, oldPath, newPath))));
      if (mapped.length !== hidden.length || mapped.some((p, i) => p !== hidden![i])) {
        hidden = mapped;
        userChanged = true;
      }
    }
    let aliases = prev.projectAliases;
    if (aliases && typeof aliases === "object") {
      const nextAliases: Record<string, string> = {};
      let aliasChanged = false;
      for (const [k, v] of Object.entries(aliases)) {
        const nk = replacePathPrefix(k, oldPath, newPath);
        if (nk !== k) aliasChanged = true;
        nextAliases[nk] = v;
      }
      if (aliasChanged) {
        aliases = nextAliases;
        userChanged = true;
      }
    }
    if (userChanged) {
      all[username] = {
        ...prev,
        ...(followed !== undefined ? { followedProjects: followed } : {}),
        ...(hidden !== undefined ? { hiddenProjects: hidden } : {}),
        ...(aliases !== undefined ? { projectAliases: aliases } : {}),
      };
      changed = true;
    }
  }
  if (changed) writeAllPrefs(all);
}

export function cleanupDeletedProjectPrefsAllUsers(projectPath: string) {
  if (!projectPath) return;
  const all = readAllPrefs();
  let changed = false;
  for (const [username, prev] of Object.entries(all)) {
    let userChanged = false;
    let followed = prev.followedProjects;
    if (Array.isArray(followed)) {
      const filtered = followed.filter((p) => !isSameOrInsidePath(projectPath, p));
      if (filtered.length !== followed.length) {
        followed = filtered;
        userChanged = true;
      }
    }
    let hidden = prev.hiddenProjects;
    if (Array.isArray(hidden)) {
      const filtered = hidden.filter((p) => !isSameOrInsidePath(projectPath, p));
      if (filtered.length !== hidden.length) {
        hidden = filtered;
        userChanged = true;
      }
    }
    let aliases = prev.projectAliases;
    if (aliases && typeof aliases === "object") {
      const nextAliases: Record<string, string> = {};
      let aliasChanged = false;
      for (const [k, v] of Object.entries(aliases)) {
        if (isSameOrInsidePath(projectPath, k)) aliasChanged = true;
        else nextAliases[k] = v;
      }
      if (aliasChanged) {
        aliases = nextAliases;
        userChanged = true;
      }
    }
    if (userChanged) {
      all[username] = {
        ...prev,
        ...(followed !== undefined ? { followedProjects: followed } : {}),
        ...(hidden !== undefined ? { hiddenProjects: hidden } : {}),
        ...(aliases !== undefined ? { projectAliases: aliases } : {}),
      };
      changed = true;
    }
  }
  if (changed) writeAllPrefs(all);
}

export function getUserPrefs(username: string): UserPrefs {
  return readAllPrefs()[username] ?? { barkUrl: "", notifyOnDone: true };
}

export function getPrefsHandler(req: Request, res: Response) {
  res.json({ prefs: getUserPrefs(req.user.username) });
}

function normalizeBarkUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, "Bark URL 格式无效，请输入类似 https://api.day.app/你的Key/");
  }
  if (parsed.protocol !== "https:") {
    throw new HttpError(400, "Bark URL 必须使用 https://");
  }
  return trimmed.replace(/\/+$/, "");
}

export function updatePrefsHandler(req: Request, res: Response) {
  const body = req.body ?? {};
  const all = readAllPrefs();
  const prev = all[req.user.username] ?? {};
  const followedProjects: string[] | undefined = Array.isArray(body.followedProjects)
    ? Array.from(
        new Set<string>(
          body.followedProjects
            .filter((item: unknown): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item: string) => item.trim())
        )
      ).slice(0, 200)
    : prev.followedProjects;
  const next: UserPrefs = {
    barkUrl: body.barkUrl !== undefined ? normalizeBarkUrl(body.barkUrl) : prev.barkUrl,
    notifyOnDone:
      typeof body.notifyOnDone === "boolean" ? body.notifyOnDone : Boolean(prev.notifyOnDone),
    ...(followedProjects !== undefined ? { followedProjects } : {}),
    ...(prev.hiddenProjects !== undefined ? { hiddenProjects: prev.hiddenProjects } : {}),
    ...(prev.projectAliases !== undefined ? { projectAliases: prev.projectAliases } : {}),
  };
  all[req.user.username] = next;
  writeAllPrefs(all);
  res.json({ prefs: next });
}

async function sendBark(barkUrl: string, title: string, body: string) {
  const endpoint = `${barkUrl.replace(/\/+$/, "")}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        body: body.slice(0, 220),
        group: "Research Studio",
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function testPushHandler(req: Request, res: Response) {
  const prefs = getUserPrefs(req.user.username);
  if (!prefs.barkUrl) {
    throw new HttpError(400, "请先保存 Bark 推送 URL");
  }
  await sendBark(prefs.barkUrl, "Research Studio 测试推送", "实时通知通道已打通！");
  res.json({ ok: true });
}

export function notifyRunFinished(
  username: string,
  projectPath: string,
  engine: EngineId,
  status: "done" | "aborted" | "error",
  preview: string,
  threadId?: string
) {
  if (status === "aborted") return;
  const prefs = getUserPrefs(username);
  const hasWebPush = hasWebPushSubscriptions(username);
  if (!prefs.notifyOnDone && !hasWebPush) return;
  const proj = path.basename(projectPath) || "research";
  const label = status === "done" ? "完成" : "出错";
  const title = `Research Studio · ${proj} (${engine.toUpperCase()} ${label})`;
  const body = (preview || (status === "done" ? "任务已完成，请打开查看结果。" : "任务执行失败")).replace(/\s+/g, " ").trim();
  if (prefs.notifyOnDone && prefs.barkUrl) {
    void sendBark(prefs.barkUrl, title, body).catch(() => {});
  }
  if (hasWebPush && prefs.notifyOnDone !== false) {
    void sendWebPushToUser(username, {
      title,
      body,
      url: threadId ? `/?thread=${encodeURIComponent(threadId)}` : "/",
      tag: threadId ? `run-${threadId}` : "run-done",
    }).catch(() => {});
  }
}

// --- Admin-only Quick Terminal Execution ---

function runShell(command: string, args: string[], cwd: string, timeoutMs = 45_000) {
  return new Promise<{ exitCode: number | null; stdout: string; stderr: string; durationMs: number }>(
    (resolve, reject) => {
      const started = Date.now();
      const child = spawn(command, args, {
        cwd,
        env: cliEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const MAX = 128 * 1024;
      let stdout = "";
      let stderr = "";
      let killedByTimeout = false;

      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        if (stdout.length < MAX) stdout += chunk.slice(0, MAX - stdout.length);
      });
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        if (stderr.length < MAX) stderr += chunk.slice(0, MAX - stderr.length);
      });

      const timer = setTimeout(() => {
        killedByTimeout = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 1500).unref();
      }, timeoutMs);

      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (killedByTimeout) {
          stderr = `${stderr}\n[Command timed out after ${Math.round(timeoutMs / 1000)}s]`.trim();
        }
        resolve({ exitCode: code, stdout, stderr, durationMs: Date.now() - started });
      });
    }
  );
}

export async function terminalExecHandler(req: Request, res: Response) {
  if (req.user.role !== "admin") {
    throw new HttpError(403, "仅管理员账号可使用远程终端");
  }
  const cwd = projectDirectory(req.user, req.body?.projectPath);
  const command = typeof req.body?.command === "string" ? req.body.command.trim() : "";
  if (!command || command.includes("\0") || command.length > 4000) {
    throw new HttpError(400, "无效命令");
  }
  const result = await runShell("/bin/zsh", ["-lc", command], cwd, 45_000);
  res.json(result);
}

// --- Git Worktrees (Paseo-style Parallel Branch Isolation) ---

export interface WorktreeInfo {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
}

export async function listWorktreesHandler(req: Request, res: Response) {
  const cwd = projectDirectory(req.user, req.query.projectPath);
  const check = await runShell("git", ["rev-parse", "--is-inside-work-tree"], cwd, 10_000);
  if (check.exitCode !== 0 || check.stdout.trim() !== "true") {
    res.json({ isGit: false, worktrees: [] });
    return;
  }
  const out = await runShell("git", ["worktree", "list", "--porcelain"], cwd, 10_000);
  if (out.exitCode !== 0) {
    res.json({ isGit: true, worktrees: [] });
    return;
  }

  const worktrees: WorktreeInfo[] = [];
  const blocks = out.stdout.trim().split(/\n\n+/);
  blocks.forEach((block, idx) => {
    let wtPath = "";
    let head = "";
    let branch = "detached";
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) wtPath = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim().slice(0, 8);
      else if (line.startsWith("branch ")) {
        branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      }
    }
    if (!wtPath) return;
    // Only expose worktrees inside user's allowed roots
    try {
      workspacePath(req.user, wtPath, "worktreePath");
      worktrees.push({ path: wtPath, branch, head, isMain: idx === 0 });
    } catch {
      // skip out-of-root worktrees
    }
  });
  res.json({ isGit: true, worktrees });
}

export async function createWorktreeHandler(req: Request, res: Response) {
  const cwd = projectDirectory(req.user, req.body?.projectPath);
  const rawBranch = typeof req.body?.branchName === "string" ? req.body.branchName.trim() : "";
  const safeBranch = rawBranch.replace(/[^a-zA-Z0-9._/-]/g, "-").replace(/^[-./]+|[-./]+$/g, "");
  if (!safeBranch || safeBranch.includes("..")) {
    throw new HttpError(400, "分支名仅支持字母、数字、点、下划线和连字符");
  }

  const topOut = await runShell("git", ["rev-parse", "--show-toplevel"], cwd, 10_000);
  if (topOut.exitCode !== 0) {
    throw new HttpError(400, "当前目录不是 Git 仓库，无法创建 Worktree");
  }
  const repoRoot = topOut.stdout.trim();
  const repoName = path.basename(repoRoot);
  const parentDir = path.dirname(repoRoot);
  const folderSuffix = safeBranch.replace(/\//g, "-");
  const targetPath = path.join(parentDir, `${repoName}--wt-${folderSuffix}`);

  // Ensure targetPath is strictly inside the user's allowed roots
  workspacePath(req.user, targetPath, "worktreePath");
  if (existsSync(targetPath)) {
    throw new HttpError(409, "同名 Worktree 目录已存在");
  }

  // Create branch if it doesn't exist yet, otherwise attach existing branch
  const refCheck = await runShell("git", ["show-ref", "--verify", "--quiet", `refs/heads/${safeBranch}`], repoRoot, 10_000);
  const args =
    refCheck.exitCode === 0
      ? ["worktree", "add", targetPath, safeBranch]
      : ["worktree", "add", "-b", safeBranch, targetPath];

  const added = await runShell("git", args, repoRoot, 20_000);
  if (added.exitCode !== 0) {
    throw new HttpError(400, added.stderr.trim() || "创建 Git Worktree 失败");
  }

  res.json({
    worktree: {
      path: targetPath,
      name: path.basename(targetPath),
      branch: safeBranch,
    },
  });
}

export async function deleteWorktreeHandler(req: Request, res: Response) {
  const cwd = projectDirectory(req.user, req.body?.projectPath);
  const target = workspacePath(req.user, req.body?.worktreePath, "worktreePath");
  if (path.resolve(target) === path.resolve(cwd)) {
    throw new HttpError(400, "不能删除主工作区");
  }
  const removed = await runShell("git", ["worktree", "remove", "--force", target], cwd, 20_000);
  if (removed.exitCode !== 0) {
    throw new HttpError(400, removed.stderr.trim() || "移除 Worktree 失败");
  }
  res.json({ ok: true });
}
