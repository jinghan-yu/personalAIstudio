import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./config";
import { HttpError, Thread, ThreadSummary } from "./types";

const filename = path.join(dataDir, "threads.json");
const MAX_TOOL_TITLE = 180;
const MAX_STORED_TOOL_INPUT = 2400;
const MAX_STORED_TOOL_OUTPUT = 4000;

export function compactToolTitle(title: string | undefined, maxLen = MAX_TOOL_TITLE): string {
  if (!title) return "";
  const oneLine = title.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1)}…`;
}

function trimStoredTool(text: string | undefined, maxLen: number): string | undefined {
  if (!text || text.length <= maxLen) return text;
  const head = Math.floor(maxLen * 0.45);
  const tail = maxLen - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n... [已省略 ${omitted} 字符] ...\n${text.slice(-tail)}`;
}

function compactThreadTools(thread: Thread): boolean {
  let changed = false;
  for (const msg of thread.messages) {
    if (!msg.tools?.length) continue;
    for (const t of msg.tools) {
      if (t.input && t.input.length > MAX_STORED_TOOL_INPUT) {
        t.input = trimStoredTool(t.input, MAX_STORED_TOOL_INPUT);
        changed = true;
      }
      if (t.output && t.output.length > MAX_STORED_TOOL_OUTPUT) {
        t.output = trimStoredTool(t.output, MAX_STORED_TOOL_OUTPUT);
        changed = true;
      }
    }
  }
  return changed;
}

function load(): Thread[] {
  try {
    return JSON.parse(readFileSync(filename, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
let compactedOnBoot = false;
const threads = new Map(load().map(thread => {
  // In-memory runs cannot survive a daemon restart.
  for (const message of thread.messages) {
    if (message.status === "running" || message.status === "queued") message.status = "aborted";
  }
  if (compactThreadTools(thread)) compactedOnBoot = true;
  return [thread.id, thread] as const;
}));
if (compactedOnBoot) {
  try {
    persist(threads);
  } catch {
    // ignore boot compaction error
  }
}

function persist(next: Map<string, Thread>) {
  const temp = `${filename}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify([...next.values()]), { mode: 0o600, flag: "wx", flush: true });
    renameSync(temp, filename);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function saveThread(thread: Thread) {
  compactThreadTools(thread);
  const next = new Map(threads).set(thread.id, thread);
  persist(next);
  threads.set(thread.id, structuredClone(thread));
}

export function deleteThread(id: string) {
  const next = new Map(threads);
  next.delete(id);
  persist(next);
  threads.delete(id);
}

function isSameOrInsidePath(base: string, candidate: string): boolean {
  if (candidate === base) return true;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return candidate.startsWith(prefix);
}

function replacePathPrefix(candidate: string, oldPath: string, newPath: string): string {
  if (candidate === oldPath) return newPath;
  const prefix = oldPath.endsWith(path.sep) ? oldPath : oldPath + path.sep;
  if (candidate.startsWith(prefix)) return newPath + candidate.slice(oldPath.length);
  return candidate;
}

export function migrateThreadsProjectPath(oldPath: string, newPath: string): string[] {
  if (!oldPath || !newPath || oldPath === newPath) return [];
  const next = new Map(threads);
  const updatedIds: string[] = [];
  const now = new Date().toISOString();
  for (const [id, rawThread] of next.entries()) {
    if (!isSameOrInsidePath(oldPath, rawThread.projectPath)) continue;
    const thread = structuredClone(rawThread);
    thread.projectPath = replacePathPrefix(thread.projectPath, oldPath, newPath);
    for (const msg of thread.messages) {
      if (!msg.attachments?.length) continue;
      for (const att of msg.attachments) {
        if (att.path && isSameOrInsidePath(oldPath, att.path)) {
          att.path = replacePathPrefix(att.path, oldPath, newPath);
          att.url = `/api/files/raw?path=${encodeURIComponent(att.path)}`;
        }
      }
    }
    thread.updatedAt = now;
    next.set(id, thread);
    updatedIds.push(id);
  }
  if (updatedIds.length > 0) {
    persist(next);
    for (const id of updatedIds) {
      threads.set(id, next.get(id)!);
    }
  }
  return updatedIds;
}

export function deleteThreadsByProject(projectPath: string, owner?: string): Thread[] {
  const next = new Map(threads);
  const removed: Thread[] = [];
  for (const [id, thread] of next.entries()) {
    if (owner !== undefined && thread.owner !== owner) continue;
    if (!isSameOrInsidePath(projectPath, thread.projectPath)) continue;
    removed.push(structuredClone(thread));
    next.delete(id);
  }
  if (removed.length > 0) {
    persist(next);
    for (const t of removed) {
      threads.delete(t.id);
    }
  }
  return removed;
}

export function ownedThread(owner: string, id: string): Thread {
  const thread = threads.get(id);
  if (!thread || thread.owner !== owner) throw new HttpError(404, "Thread not found");
  return structuredClone(thread);
}

export function listThreads(owner: string, projectPath?: string): Thread[] {
  return [...threads.values()].filter(thread =>
    thread.owner === owner && (projectPath === undefined || projectPath === thread.projectPath))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      b.updatedAt.localeCompare(a.updatedAt));
}

export function summarize(thread: Thread, activeRunId?: string): ThreadSummary {
  const last = thread.messages.at(-1);
  return {
    id: thread.id, title: thread.title, projectPath: thread.projectPath, engine: thread.engine,
    pinned: thread.pinned, messageCount: thread.messages.length,
    lastMessagePreview: last?.content.slice(0, 120), activeRunId,
    createdAt: thread.createdAt, updatedAt: thread.updatedAt,
  };
}
