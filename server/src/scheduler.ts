import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Request, Response } from "express";
import { accounts, cliEnv, dataDir } from "./config";
import { getUserPrefs } from "./extras";
import { projectDirectory } from "./files";
import { getActive, startRun } from "./runners";
import { listThreads, ownedThread, saveThread } from "./store";
import { EngineId, HttpError, isEngine, Thread } from "./types";
import { sendWebPushToUser } from "./webpush";

export type ScheduleKind = "shell" | "ai";
export type NotifyMode = "on_change" | "always" | "never";

export interface ScheduleRunRecord {
  at: string;
  status: "ok" | "error";
  changed: boolean;
  summary: string;
  output: string;
  threadId?: string;
}

export interface ScheduleTask {
  id: string;
  owner: string;
  name: string;
  enabled: boolean;
  kind: ScheduleKind;
  projectPath: string;
  intervalMinutes: number;
  intervalSeconds?: number;
  oneShot?: boolean;
  notifyMode: NotifyMode;
  // Shell mode
  command?: string;
  // AI mode
  engine?: EngineId;
  model?: string;
  prompt?: string;
  threadId?: string;
  // Runtime state
  lastRunAt?: string;
  nextRunAt?: string;
  lastStatus?: "ok" | "error" | "running";
  lastFingerprint?: string;
  history: ScheduleRunRecord[];
  createdAt: string;
  updatedAt: string;
}

const schedulesFile = path.join(dataDir, "schedules.json");
const runningSchedules = new Set<string>();
let schedulesCache: ScheduleTask[] = loadAll();
let ticker: NodeJS.Timeout | undefined;

function loadAll(): ScheduleTask[] {
  if (!existsSync(schedulesFile)) return [];
  try {
    const parsed = JSON.parse(readFileSync(schedulesFile, "utf8"));
    return Array.isArray(parsed) ? (parsed as ScheduleTask[]) : [];
  } catch {
    return [];
  }
}

function saveAll() {
  const tmp = `${schedulesFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(schedulesCache, null, 2), { mode: 0o600 });
  renameSync(tmp, schedulesFile);
}

function ownedSchedule(owner: string, id: string): ScheduleTask {
  const found = schedulesCache.find((s) => s.id === id && s.owner === owner);
  if (!found) throw new HttpError(404, "定时巡检任务不存在");
  return found;
}

async function sendBarkDirect(owner: string, title: string, body: string, threadId?: string) {
  void sendWebPushToUser(owner, {
    title,
    body,
    url: threadId ? `/?thread=${encodeURIComponent(threadId)}` : "/",
    tag: "research-patrol",
  }).catch(() => {});

  const prefs = getUserPrefs(owner);
  if (!prefs.barkUrl) return;
  const endpoint = `${prefs.barkUrl.replace(/\/+$/, "")}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        body: body.slice(0, 260),
        group: "Research Studio Patrol",
      }),
      signal: controller.signal,
    });
  } catch {
    // ignore push errors
  } finally {
    clearTimeout(timer);
  }
}

function runShellCommand(command: string, cwd: string, timeoutMs = 45_000) {
  return new Promise<{ exitCode: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("/bin/zsh", ["-lc", command], {
      cwd,
      env: cliEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const MAX = 64 * 1024;
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (c: string) => {
      if (stdout.length < MAX) stdout += c.slice(0, MAX - stdout.length);
    });
    child.stderr?.setEncoding("utf8").on("data", (c: string) => {
      if (stderr.length < MAX) stderr += c.slice(0, MAX - stderr.length);
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1500).unref();
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: -1, stdout, stderr: err.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr });
    });
  });
}

// Strip volatile elapsed clock columns (like Slurm TIME `1:23:45` or `12:34`) when checking if queue state changed
function fingerprintOutput(text: string): string {
  return text
    .replace(/\b\d+-\d{2}:\d{2}:\d{2}\b/g, "TIME")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, "TIME")
    .replace(/\s+/g, " ")
    .trim();
}

function nextRunIso(intervalMinutes: number, fromMs = Date.now(), intervalSeconds?: number): string {
  const deltaMs = intervalSeconds && intervalSeconds > 0 ? intervalSeconds * 1000 : intervalMinutes * 60_000;
  return new Date(fromMs + deltaMs).toISOString();
}

export async function executeSchedule(task: ScheduleTask): Promise<ScheduleRunRecord> {
  if (runningSchedules.has(task.id)) {
    throw new HttpError(409, "该巡检任务正在执行中");
  }
  const account = accounts.find((a) => a.user.username === task.owner);
  if (!account) {
    throw new HttpError(404, "任务所属账号不存在");
  }
  const user = account.user;

  runningSchedules.add(task.id);
  const nowIso = new Date().toISOString();
  task.lastStatus = "running";
  task.lastRunAt = nowIso;
  if (task.oneShot) {
    task.enabled = false;
    task.nextRunAt = undefined;
  } else {
    task.nextRunAt = task.enabled ? nextRunIso(task.intervalMinutes, Date.now(), task.intervalSeconds) : undefined;
  }
  task.updatedAt = nowIso;
  saveAll();

  try {
    const cwd = projectDirectory(user, task.projectPath);

    if (task.kind === "shell") {
      if (user.role !== "admin") {
        throw new Error("仅管理员可运行 Shell 定时巡检");
      }
      const cmd = (task.command || "").trim();
      if (!cmd) throw new Error("巡检命令为空");
      const res = await runShellCommand(cmd, cwd, 45_000);
      const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n--- stderr ---\n");
      const ok = res.exitCode === 0;
      const fp = fingerprintOutput(combined);
      const changed = task.lastFingerprint !== undefined && task.lastFingerprint !== fp;
      task.lastFingerprint = fp;

      const firstLines = combined.split("\n").filter(Boolean).slice(0, 3).join(" | ").slice(0, 180);
      const record: ScheduleRunRecord = {
        at: new Date().toISOString(),
        status: ok ? "ok" : "error",
        changed,
        summary: ok ? (changed ? `[状态变化] ${firstLines || "执行成功"}` : firstLines || "状态无变化") : `exit ${res.exitCode}: ${firstLines}`,
        output: combined || "(无输出)",
      };
      task.lastStatus = record.status;
      task.history = [record, ...task.history].slice(0, 20);
      task.updatedAt = new Date().toISOString();
      saveAll();

      const shouldNotify =
        task.notifyMode === "always" ||
        (task.notifyMode === "on_change" && (changed || !ok));
      if (shouldNotify) {
        const tag = !ok ? "异常" : changed ? "状态变化" : "巡检报告";
        await sendBarkDirect(task.owner, `巡检 · ${task.name} (${tag})`, record.output);
      }
      return record;
    }

    // AI Patrol mode: run one clean turn into the bound thread (or dedicated patrol thread)
    const engine: EngineId = task.engine && isEngine(task.engine) ? task.engine : "agy";
    if (engine === "claude") {
      throw new Error("为避免消费级订阅触发自动化风控，定时巡检不支持使用 Claude，请改用 AGY 或 Codex");
    }
    const prompt = (task.prompt || "").trim();
    if (!prompt) throw new Error("AI 巡检提示词为空");

    let thread = task.threadId
      ? listThreads(user.username).find((t) => t.id === task.threadId)
      : undefined;
    if (thread && getActive(thread.id)) {
      // Thread is busy right now (user actively chatting); reschedule gently in 2 minutes
      task.lastStatus = "ok";
      task.nextRunAt = nextRunIso(2);
      task.updatedAt = new Date().toISOString();
      saveAll();
      return {
        at: new Date().toISOString(),
        status: "ok",
        changed: false,
        summary: "对话当前忙碌，已顺延 2 分钟后巡检",
        output: "对话正在执行其他回复，已自动顺延 2 分钟。",
        threadId: thread.id,
      };
    }

    if (!thread) {
      const ts = new Date().toISOString();
      thread = {
        id: randomUUID(),
        owner: user.username,
        title: `[定时巡检] ${task.name}`,
        projectPath: cwd,
        engine,
        model: task.model,
        engineSessions: {},
        messages: [],
        createdAt: ts,
        updatedAt: ts,
      } as Thread;
      saveThread(thread);
      task.threadId = thread.id;
    }

    const wrappedPrompt =
      `[定时巡检唤醒 · ${task.name} @ ${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}]\n` +
      `${prompt}`;

    startRun(user, thread, engine, wrappedPrompt, "auto", undefined, task.model, undefined);

    const record: ScheduleRunRecord = {
      at: new Date().toISOString(),
      status: "ok",
      changed: true,
      summary: `已触发 ${engine.toUpperCase()} (${task.model || "default"}) 执行本轮巡检`,
      output: `已提交至专属对话「${thread.title}」，完成后将自动保存并按通知设置推送。`,
      threadId: thread.id,
    };
    task.lastStatus = "ok";
    task.history = [record, ...task.history].slice(0, 20);
    task.updatedAt = new Date().toISOString();
    saveAll();
    return record;
  } catch (err) {
    const message = err instanceof Error ? err.message : "巡检执行失败";
    const record: ScheduleRunRecord = {
      at: new Date().toISOString(),
      status: "error",
      changed: true,
      summary: message,
      output: message,
    };
    task.lastStatus = "error";
    task.history = [record, ...task.history].slice(0, 20);
    task.updatedAt = new Date().toISOString();
    saveAll();
    if (task.notifyMode !== "never") {
      await sendBarkDirect(task.owner, `巡检异常 · ${task.name}`, message);
    }
    return record;
  } finally {
    runningSchedules.delete(task.id);
  }
}

export function startSchedulerLoop() {
  if (ticker) return;
  ticker = setInterval(() => {
    const now = Date.now();
    for (const task of schedulesCache) {
      if (!task.enabled || runningSchedules.has(task.id)) continue;
      const due = task.nextRunAt ? Date.parse(task.nextRunAt) : 0;
      if (!due || now >= due) {
        void executeSchedule(task).catch(() => {});
      }
    }
  }, 5_000);
  ticker.unref();
}

export function stopSchedulerLoop() {
  if (ticker) {
    clearInterval(ticker);
    ticker = undefined;
  }
}

// --- Express Handlers ---

export function listSchedulesHandler(req: Request, res: Response) {
  const list = schedulesCache
    .filter((s) => s.owner === req.user.username)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ schedules: list });
}

export function createScheduleHandler(req: Request, res: Response) {
  const b = req.body ?? {};
  const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 60) : "";
  if (!name) throw new HttpError(400, "请输入巡检任务名称");

  const kind: ScheduleKind = b.kind === "ai" ? "ai" : "shell";
  if (kind === "shell" && req.user.role !== "admin") {
    throw new HttpError(403, "仅管理员可创建 Shell 定时巡检");
  }

  const projectPath = projectDirectory(req.user, b.projectPath);
  const intervalMinutes = Math.max(5, Math.min(1440, Math.round(Number(b.intervalMinutes) || 30)));
  const notifyMode: NotifyMode =
    b.notifyMode === "always" || b.notifyMode === "never" ? b.notifyMode : "on_change";

  let command: string | undefined;
  let engine: EngineId | undefined;
  let model: string | undefined;
  let prompt: string | undefined;
  let threadId: string | undefined;

  if (typeof b.threadId === "string" && b.threadId.trim()) {
    const bound = ownedThread(req.user.username, b.threadId.trim());
    threadId = bound.id;
  }

  if (kind === "shell") {
    command = typeof b.command === "string" ? b.command.trim() : "";
    if (!command || command.includes("\0")) throw new HttpError(400, "请输入要定时执行的命令");
  } else {
    engine = isEngine(b.engine) ? b.engine : "agy";
    if (engine === "claude") {
      throw new HttpError(400, "为避免消费级订阅触发自动化风控，定时巡检暂不支持使用 Claude，请改用 AGY 或 Codex");
    }
    model = typeof b.model === "string" && b.model.trim() ? b.model.trim() : undefined;
    prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
    if (!prompt || prompt.includes("\0")) throw new HttpError(400, "请输入 AI 巡检提示词");
  }

  const enabled = b.enabled !== false;
  const nowIso = new Date().toISOString();
  const task: ScheduleTask = {
    id: randomUUID(),
    owner: req.user.username,
    name,
    enabled,
    kind,
    projectPath,
    intervalMinutes,
    notifyMode,
    command,
    engine,
    model,
    prompt,
    threadId,
    nextRunAt: enabled ? nextRunIso(intervalMinutes) : undefined,
    history: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  schedulesCache.push(task);
  saveAll();
  res.json({ schedule: task });
}

function parseCronIntervalMinutes(cron?: string): number {
  if (!cron) return 30;
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return 30;
  const [minField, hourField] = parts;
  const mStep = /^\*\/(\d+)$/.exec(minField);
  if (mStep) return Math.max(1, Number(mStep[1]));
  if (minField === "*") return 1;
  const hStep = /^\*\/(\d+)$/.exec(hourField);
  if (hStep) return Math.max(1, Number(hStep[1])) * 60;
  if (hourField === "*") return 60;
  return 1440;
}

export function adoptAgySchedule(
  owner: string,
  threadId: string,
  params: { DurationSeconds?: number; CronExpression?: string; Prompt?: string },
  engine: EngineId,
  model?: string
): ScheduleTask | undefined {
  const prompt = typeof params.Prompt === "string" && params.Prompt.trim() ? params.Prompt.trim() : "";
  if (!prompt) return undefined;
  const thread = ownedThread(owner, threadId);
  const durSec = typeof params.DurationSeconds === "number" && params.DurationSeconds > 0
    ? Math.max(5, Math.round(params.DurationSeconds))
    : undefined;
  const oneShot = Boolean(durSec && !params.CronExpression);
  const intervalMinutes = oneShot
    ? Math.max(1, Math.round((durSec || 60) / 60))
    : parseCronIntervalMinutes(params.CronExpression);
  const intervalSeconds = oneShot ? durSec : undefined;
  const nowIso = new Date().toISOString();

  // Reuse existing AI patrol on the same thread to keep sidebar tidy
  const existing = schedulesCache.find(
    (s) => s.owner === owner && s.threadId === thread.id && s.kind === "ai"
  );
  if (existing) {
    existing.enabled = true;
    existing.oneShot = oneShot;
    existing.intervalMinutes = intervalMinutes;
    existing.intervalSeconds = intervalSeconds;
    existing.prompt = prompt;
    existing.engine = engine;
    existing.model = model || thread.model;
    existing.nextRunAt = nextRunIso(intervalMinutes, Date.now(), intervalSeconds);
    existing.updatedAt = nowIso;
    saveAll();
    return existing;
  }

  const task: ScheduleTask = {
    id: randomUUID(),
    owner,
    name: `${thread.title.slice(0, 22)} · 自动巡检`,
    enabled: true,
    kind: "ai",
    projectPath: thread.projectPath,
    intervalMinutes,
    intervalSeconds,
    oneShot,
    notifyMode: "always",
    engine,
    model: model || thread.model,
    prompt,
    threadId: thread.id,
    nextRunAt: nextRunIso(intervalMinutes, Date.now(), intervalSeconds),
    history: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  schedulesCache.push(task);
  saveAll();
  return task;
}

export function internalCreatePatrol(
  owner: string,
  threadId: string,
  name: string,
  intervalMinutes: number,
  prompt: string,
  engine?: EngineId,
  model?: string
): ScheduleTask {
  const thread = ownedThread(owner, threadId);
  const resolvedEngine = engine || thread.engine;
  if (resolvedEngine === "claude") {
    throw new HttpError(400, "为避免消费级订阅触发自动化风控，定时巡检暂不支持使用 Claude，请改用 AGY 或 Codex");
  }
  const clamped = Math.max(5, Math.min(1440, Math.round(intervalMinutes || 30)));
  const nowIso = new Date().toISOString();
  // Replace existing AI patrol bound to the same thread + name to avoid duplicates
  const existing = schedulesCache.find(
    (s) => s.owner === owner && s.threadId === thread.id && s.kind === "ai"
  );
  if (existing) {
    existing.name = name || existing.name;
    existing.intervalMinutes = clamped;
    existing.prompt = prompt;
    existing.engine = engine || thread.engine;
    existing.model = model || thread.model;
    existing.enabled = true;
    existing.nextRunAt = nextRunIso(clamped);
    existing.updatedAt = nowIso;
    saveAll();
    return existing;
  }
  const task: ScheduleTask = {
    id: randomUUID(),
    owner,
    name: name || `${path.basename(thread.projectPath)} 自动巡检`,
    enabled: true,
    kind: "ai",
    projectPath: thread.projectPath,
    intervalMinutes: clamped,
    notifyMode: "always",
    engine: engine || thread.engine,
    model: model || thread.model,
    prompt,
    threadId: thread.id,
    nextRunAt: nextRunIso(clamped),
    history: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  schedulesCache.push(task);
  saveAll();
  return task;
}

export function internalListPatrols(owner: string, threadId?: string): ScheduleTask[] {
  return schedulesCache.filter(
    (s) => s.owner === owner && (!threadId || s.threadId === threadId)
  );
}

export function internalStopPatrol(owner: string, idOrThreadId: string): boolean {
  const before = schedulesCache.length;
  schedulesCache = schedulesCache.filter(
    (s) => !(s.owner === owner && (s.id === idOrThreadId || s.threadId === idOrThreadId))
  );
  if (schedulesCache.length !== before) {
    saveAll();
    return true;
  }
  return false;
}

function isSameOrInsideSchedulePath(base: string, candidate: string): boolean {
  if (candidate === base) return true;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return candidate.startsWith(prefix);
}

export function migrateSchedulesProjectPath(oldPath: string, newPath: string): number {
  if (!oldPath || !newPath || oldPath === newPath) return 0;
  let count = 0;
  const nowIso = new Date().toISOString();
  const prefix = oldPath.endsWith(path.sep) ? oldPath : oldPath + path.sep;
  for (const task of schedulesCache) {
    if (task.projectPath === oldPath) {
      task.projectPath = newPath;
      task.updatedAt = nowIso;
      count += 1;
    } else if (task.projectPath.startsWith(prefix)) {
      task.projectPath = newPath + task.projectPath.slice(oldPath.length);
      task.updatedAt = nowIso;
      count += 1;
    }
  }
  if (count > 0) saveAll();
  return count;
}

export function deleteSchedulesForProject(
  projectPath: string,
  owner?: string,
  deletedThreadIds?: Set<string>
): number {
  const before = schedulesCache.length;
  schedulesCache = schedulesCache.filter((task) => {
    if (owner !== undefined && task.owner !== owner) return true;
    if (isSameOrInsideSchedulePath(projectPath, task.projectPath)) return false;
    if (deletedThreadIds && task.threadId && deletedThreadIds.has(task.threadId)) return false;
    return true;
  });
  const removed = before - schedulesCache.length;
  if (removed > 0) saveAll();
  return removed;
}

export function updateScheduleHandler(req: Request, res: Response) {
  const task = ownedSchedule(req.user.username, String(req.params.id));
  const b = req.body ?? {};
  if (typeof b.name === "string" && b.name.trim()) task.name = b.name.trim().slice(0, 60);
  if (typeof b.enabled === "boolean") {
    task.enabled = b.enabled;
    task.nextRunAt = task.enabled ? nextRunIso(task.intervalMinutes) : undefined;
  }
  if (b.intervalMinutes !== undefined) {
    task.intervalMinutes = Math.max(5, Math.min(1440, Math.round(Number(b.intervalMinutes) || 30)));
    if (task.enabled) task.nextRunAt = nextRunIso(task.intervalMinutes);
  }
  if (b.notifyMode === "on_change" || b.notifyMode === "always" || b.notifyMode === "never") {
    task.notifyMode = b.notifyMode;
  }
  if (task.kind === "shell" && typeof b.command === "string" && b.command.trim()) {
    task.command = b.command.trim();
  }
  if (task.kind === "ai") {
    if (isEngine(b.engine)) {
      if (b.engine === "claude") {
        throw new HttpError(400, "为避免消费级订阅触发自动化风控，定时巡检暂不支持使用 Claude，请改用 AGY 或 Codex");
      }
      task.engine = b.engine;
    }
    if (typeof b.model === "string") task.model = b.model.trim() || undefined;
    if (typeof b.prompt === "string" && b.prompt.trim()) task.prompt = b.prompt.trim();
  }
  task.updatedAt = new Date().toISOString();
  saveAll();
  res.json({ schedule: task });
}

export function deleteScheduleHandler(req: Request, res: Response) {
  const task = ownedSchedule(req.user.username, String(req.params.id));
  schedulesCache = schedulesCache.filter((s) => s.id !== task.id);
  saveAll();
  res.json({ ok: true });
}

export async function runScheduleNowHandler(req: Request, res: Response) {
  const task = ownedSchedule(req.user.username, String(req.params.id));
  const record = await executeSchedule(task);
  res.json({ schedule: task, record });
}
