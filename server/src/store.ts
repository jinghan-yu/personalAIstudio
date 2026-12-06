import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./config";
import { HttpError, Thread, ThreadSummary } from "./types";

const filename = path.join(dataDir, "threads.json");
function load(): Thread[] {
  try {
    return JSON.parse(readFileSync(filename, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
const threads = new Map(load().map(thread => {
  // In-memory runs cannot survive a daemon restart.
  for (const message of thread.messages) {
    if (message.status === "running" || message.status === "queued") message.status = "aborted";
  }
  return [thread.id, thread] as const;
}));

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
