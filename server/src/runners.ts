import { ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Response } from "express";
import { allowFriendClaude, cliEnv, dataDir, executableDirs, internalTokenFor, keychainPassword, port } from "./config";
import { notifyRunFinished } from "./extras";
import { buildAssistantContextBlock, getAssistantThreadId } from "./assistant";
import { adoptAgySchedule } from "./scheduler";
import { attachmentsFor, projectDirectory } from "./files";
import { attemptAgyAcp, attemptCodexAppServer, LiveEngineSink } from "./live_engines";
import { compactToolTitle, ownedThread, saveThread } from "./store";
import { Attachment, EngineId, HttpError, Message, MessageUsage, Mode, RunEvent, RunStatus, Thread, ToolEvent, UserInfo } from "./types";

interface Run {
  id: string;
  user: UserInfo;
  threadId: string;
  threadTitle: string;
  projectPath: string;
  engine: EngineId;
  mode: Mode;
  model?: string;
  effort?: string;
  status: RunStatus;
  startedAt: string;
  assistant: Message;
  priorAssistants: Message[];
  pendingSteers: string[];
  steerHandler?: (text: string) => Promise<void>;
  steerClosed?: boolean;
  prompt: string;
  handoffPrompt: string;
  session?: string;
  pendingSession?: string;
  subscribers: Set<Response>;
  controller: AbortController;
}

const runs = new Map<string, Run>();
const active = new Map<string, Run>();
const claudeQueue: Run[] = [];
const CLAUDE_COOLDOWN_MS = 3000;
const SSE_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const FINISHED_RUN_TTL_MS = 10 * 60_000;
const CLAUDE_PRINT_BG_WAIT_CEILING_MS = process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS || "3600000";
let claudeBusy = false;

export function executableExists(engine: EngineId) {
  return executableDirs.some(dir => {
    try {
      const filename = path.join(dir, engine);
      accessSync(filename, constants.X_OK);
      return statSync(filename).isFile();
    } catch {
      return false;
    }
  });
}

function sendPayload(res: Response, payload: string, force = false) {
  if (res.destroyed) return;
  // Disconnect genuinely stalled clients so they can reconnect and receive a fresh snapshot.
  if (!force && res.writableLength > SSE_MAX_BUFFER_BYTES) {
    res.destroy();
    return;
  }
  res.write(payload);
}

function send(res: Response, event: RunEvent, force = false) {
  sendPayload(res, `data: ${JSON.stringify(event)}\n\n`, force);
}

function emit(run: Run, event: RunEvent) {
  if (run.subscribers.size === 0) return;
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of run.subscribers) sendPayload(res, payload);
}

function setStatus(run: Run, status: RunStatus) {
  run.assistant.status = run.status = status;
  emit(run, { type: "status", status, engine: run.engine, messageId: run.assistant.id });
}

export function getActive(threadId: string) {
  const run = active.get(threadId);
  return run && {
    runId: run.id,
    status: run.status,
    engine: run.engine,
    supportsMidRun: !run.steerClosed,
  };
}

export function withLiveRun(thread: Thread): Thread {
  const run = active.get(thread.id);
  if (!run) return thread;
  const liveById = new Map<string, Message>();
  for (const prior of run.priorAssistants) {
    liveById.set(prior.id, structuredClone(prior));
  }
  liveById.set(run.assistant.id, structuredClone(run.assistant));
  let changed = false;
  const messages = thread.messages.map(message => {
    const live = liveById.get(message.id);
    if (!live) return message;
    changed = true;
    return live;
  });
  return changed ? { ...thread, messages } : thread;
}

export function listRuns(owner: string) {
  return [...active.values()].filter(run => run.user.username === owner).map(run => ({
    runId: run.id, threadId: run.threadId, threadTitle: run.threadTitle, projectPath: run.projectPath,
    engine: run.engine, status: run.status, startedAt: run.startedAt, supportsMidRun: !run.steerClosed,
  }));
}

export function listRunsInPath(targetPath: string, owner?: string) {
  const prefix = targetPath.endsWith(path.sep) ? targetPath : targetPath + path.sep;
  return [...active.values()]
    .filter(run =>
      (owner === undefined || run.user.username === owner) &&
      (run.projectPath === targetPath || run.projectPath.startsWith(prefix))
    )
    .map(run => ({
      runId: run.id, threadId: run.threadId, threadTitle: run.threadTitle, projectPath: run.projectPath,
      engine: run.engine, status: run.status, owner: run.user.username,
    }));
}

function ownedRun(owner: string, id: string) {
  const run = runs.get(id);
  if (!run || run.user.username !== owner) throw new HttpError(404, "Run not found");
  return run;
}

function scheduleRunCleanup(runId: string) {
  const timer = setTimeout(() => {
    const existing = runs.get(runId);
    if (existing && active.get(existing.threadId) !== existing) {
      runs.delete(runId);
    }
  }, FINISHED_RUN_TTL_MS);
  timer.unref();
}

export function streamRun(owner: string, id: string, res: Response) {
  const run = ownedRun(owner, id);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  const snapshotMessage = structuredClone(run.assistant);
  const priorMessages = run.priorAssistants.length
    ? run.priorAssistants.map(m => structuredClone(m))
    : undefined;
  if (active.get(run.threadId) !== run) {
    if (run.assistant.error) send(res, { type: "error", error: run.assistant.error, messageId: run.assistant.id }, true);
    send(res, { type: "done", message: snapshotMessage, ...(priorMessages ? { priorMessages } : {}) }, true);
    res.end();
    return;
  }
  send(res, { type: "snapshot", message: snapshotMessage, ...(priorMessages ? { priorMessages } : {}) }, true);
  if (res.destroyed) return;
  run.subscribers.add(res);
  const timer = setInterval(() => {
    if (res.writableLength > SSE_MAX_BUFFER_BYTES) res.destroy();
    else res.write(": keepalive\n\n");
  }, 15_000);
  timer.unref();
  res.on("close", () => {
    clearInterval(timer);
    run.subscribers.delete(res);
  });
}

function finish(run: Run, status: "done" | "aborted" | "error", error?: string) {
  if (active.get(run.threadId) !== run) return;
  run.steerClosed = true;
  run.steerHandler = undefined;
  run.pendingSteers.length = 0;
  // Ensure no prior split assistant retains a dangling "running" tool spinner once the whole run ends
  const fallbackToolStatus: ToolEvent["status"] = status === "done" ? "done" : "error";
  for (const prior of run.priorAssistants) {
    if (prior.tools) {
      for (const t of prior.tools) {
        if (t.status === "running") t.status = fallbackToolStatus;
      }
    }
  }
  run.assistant.error = error;
  run.assistant.status = status;
  let persistenceError: unknown;
  try {
    const thread = ownedThread(run.user.username, run.threadId);
    let updatedAny = false;
    for (const prior of run.priorAssistants) {
      const pIdx = thread.messages.findIndex(message => message.id === prior.id);
      if (pIdx !== -1) {
        thread.messages[pIdx] = prior;
        updatedAny = true;
      }
    }
    const index = thread.messages.findIndex(message => message.id === run.assistant.id);
    if (index !== -1) {
      thread.messages[index] = run.assistant;
      updatedAny = true;
    }
    if (updatedAny) {
      if (run.pendingSession && status === "done") thread.engineSessions[run.engine] = run.pendingSession;
      thread.updatedAt = new Date().toISOString();
      saveThread(thread);
    }
  } catch (cause) {
    persistenceError = cause;
    status = "error";
    error = "Could not persist run results";
    run.assistant.error = error;
  }
  active.delete(run.threadId);
  scheduleRunCleanup(run.id);
  setStatus(run, status);
  if (error) emit(run, { type: "error", error, messageId: run.assistant.id });
  const priorMessages = run.priorAssistants.length
    ? run.priorAssistants.map(m => structuredClone(m))
    : undefined;
  emit(run, {
    type: "done",
    message: structuredClone(run.assistant),
    ...(priorMessages ? { priorMessages } : {}),
  });
  for (const res of run.subscribers) res.end();
  run.subscribers.clear();
  notifyRunFinished(
    run.user.username,
    run.projectPath,
    run.engine,
    status,
    error || run.assistant.content,
    run.threadId
  );
  if (persistenceError) console.error("Run persistence failed", persistenceError);
}

export function abortThread(threadId: string, deleting = false) {
  const run = active.get(threadId);
  if (run) abort(run, deleting);
}

export function stopRun(owner: string, id: string) {
  abort(ownedRun(owner, id));
}

function abort(run: Run, deleting = false) {
  if (active.get(run.threadId) !== run) return;
  run.steerClosed = true;
  run.steerHandler = undefined;
  run.pendingSteers.length = 0;
  run.controller.abort();
  const index = claudeQueue.indexOf(run);
  if (index !== -1) claudeQueue.splice(index, 1);
  if (deleting) {
    active.delete(run.threadId);
    scheduleRunCleanup(run.id);
    setStatus(run, "aborted");
    emit(run, { type: "done", message: structuredClone(run.assistant) });
    for (const res of run.subscribers) res.end();
    run.subscribers.clear();
    return;
  }
  finish(run, "aborted");
}

export function abortAll() {
  for (const run of active.values()) abort(run);
}

function contextPrefix(messages: Message[]) {
  const recent = messages.slice(-6).map(message =>
    `${message.role === "user" ? "User" : "Assistant"}: ${message.content.trim()}`);
  const budget = Math.floor(3800 / Math.max(recent.length, 1));
  const lines = recent.map(line => line.length > budget ? `${line.slice(0, budget - 1).trimEnd()}…` : line);
  return lines.length ? `[Previous conversation]\n${lines.join("\n")}\n\n` : "";
}

export function startRun(
  user: UserInfo, thread: Thread, engine: EngineId, content: string, mode: Mode, attachments?: Attachment[],
  model?: string, effort?: string,
) {
  if (engine === "claude" && user.role !== "admin" && !allowFriendClaude) {
    throw new HttpError(403, "Claude 个人订阅仅限管理员本人使用（防多人共享风控），请改用 AGY 或 Codex");
  }
  if (active.has(thread.id)) throw new HttpError(409, "Thread already has an active run");
  const queued = engine === "claude" && (claudeBusy || claudeQueue.length > 0);
  const timestamp = new Date().toISOString();
  const status = queued ? "queued" : "running";
  const userMessage: Message = { id: randomUUID(), role: "user", content, attachments, createdAt: timestamp };
  const assistantMessage: Message = {
    id: randomUUID(), role: "assistant", engine, model, effort, content: "", status, createdAt: timestamp,
  };
  const attachmentSuffix = attachments?.length ?
    `\n\n[Attached files in workspace]\n${attachments.map(file => `- ${file.name}: ${file.path}`).join("\n")}` : "";
  const isAssistantThread = thread.id === getAssistantThreadId(user.username);
  const assistantPrefix = isAssistantThread ? `${buildAssistantContextBlock(user.username)}\n` : "";
  const prefix = contextPrefix(thread.messages);
  const previousEngine = thread.messages.findLast(message => message.role === "assistant")?.engine;
  const session = thread.engineSessions[engine];
  const run: Run = {
    id: randomUUID(), user, threadId: thread.id, threadTitle: thread.title,
    projectPath: thread.projectPath, engine, mode, model, effort, status, startedAt: timestamp,
    assistant: { ...assistantMessage }, priorAssistants: [], pendingSteers: [],
    session, subscribers: new Set(),
    controller: new AbortController(), handoffPrompt: assistantPrefix + prefix + content + attachmentSuffix,
    prompt: assistantPrefix + (!session || (previousEngine && previousEngine !== engine) ? prefix : "") + content + attachmentSuffix,
  };
  if (thread.title === "New Conversation" && content.trim()) {
    thread.title = Array.from(content.trim().replace(/\s+/g, " ")).slice(0, 36).join("");
    run.threadTitle = thread.title;
  }
  thread.engine = engine;
  thread.model = model;
  thread.effort = effort;
  thread.updatedAt = timestamp;
  thread.messages.push(userMessage, assistantMessage);
  saveThread(thread);
  runs.set(run.id, run);
  active.set(thread.id, run);
  setStatus(run, status);
  if (engine === "claude") {
    claudeQueue.push(run);
    drainClaude();
  } else {
    void execute(run);
  }
  return { runId: run.id, userMessage, assistantMessage, steered: false, queued };
}

export async function steerActiveRun(
  user: UserInfo,
  thread: Thread,
  content: string,
  attachments?: Attachment[],
): Promise<{
  runId: string;
  userMessage: Message;
  assistantMessage: Message;
  steered: true;
  queued: false;
  splitFromMessageId?: string;
} | null> {
  const run = active.get(thread.id);
  if (!run || run.user.username !== user.username || run.steerClosed || run.controller.signal.aborted) {
    return null;
  }
  const timestamp = new Date().toISOString();
  const attachmentSuffix = attachments?.length
    ? `\n\n[Attached files in workspace]\n${attachments.map(file => `- ${file.name}: ${file.path}`).join("\n")}`
    : "";
  const steerPrompt = content + attachmentSuffix;
  const userMessage: Message = {
    id: randomUUID(),
    role: "user",
    content,
    attachments,
    midRun: true,
    createdAt: timestamp,
  };

  const cur = run.assistant;
  const hasVisibleProgress = Boolean(
    cur.content.trim() || (cur.thinking && cur.thinking.trim()) || (cur.tools && cur.tools.length > 0)
  );
  let splitFromMessageId: string | undefined;

  if (!hasVisibleProgress) {
    const idx = thread.messages.findIndex(m => m.id === cur.id);
    if (idx !== -1) thread.messages.splice(idx, 0, userMessage);
    else thread.messages.push(userMessage);
    thread.updatedAt = timestamp;
    saveThread(thread);
    emit(run, { type: "user_injected", userMessage, beforeMessageId: cur.id });
  } else {
    const sealed = cur;
    sealed.status = "done";
    run.priorAssistants.push(sealed);
    splitFromMessageId = sealed.id;

    const nextAssistant: Message = {
      id: randomUUID(),
      role: "assistant",
      engine: run.engine,
      model: run.model,
      effort: run.effort,
      content: "",
      status: "running",
      createdAt: timestamp,
    };

    const idx = thread.messages.findIndex(m => m.id === sealed.id);
    if (idx !== -1) thread.messages[idx] = sealed;
    thread.messages.push(userMessage, nextAssistant);
    thread.updatedAt = timestamp;
    saveThread(thread);

    run.assistant = nextAssistant;
    emit(run, {
      type: "turn_split",
      sealedMessage: structuredClone(sealed),
      userMessage,
      assistantMessage: nextAssistant,
    });
  }

  if (run.steerHandler) {
    try {
      await run.steerHandler(steerPrompt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "RUN_CLOSING") {
        console.warn(`[steer] run ${run.id} closed during mid-run dispatch`);
      } else {
        console.error(`[steer] run ${run.id} dispatch error:`, err);
      }
    }
  } else {
    run.pendingSteers.push(steerPrompt);
  }

  return {
    runId: run.id,
    userMessage,
    assistantMessage: run.assistant,
    steered: true,
    queued: false,
    ...(splitFromMessageId ? { splitFromMessageId } : {}),
  };
}

function drainClaude() {
  if (claudeBusy || !claudeQueue.length) return;
  const run = claudeQueue.shift()!;
  claudeBusy = true;
  void execute(run).finally(() => {
    if (claudeQueue.length > 0) {
      const timer = setTimeout(() => {
        claudeBusy = false;
        drainClaude();
      }, CLAUDE_COOLDOWN_MS);
      timer.unref();
    } else {
      claudeBusy = false;
    }
  });
}

function launch(
  command: string, args: string[], cwd: string, signal: AbortSignal, silent = false,
  extraEnv?: Record<string, string | undefined>, pipeStdin = false,
) {
  signal.throwIfAborted();
  const env = extraEnv ? { ...cliEnv } : cliEnv;
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v !== undefined) env[k] = v;
    }
  }
  const child = spawn(command, args, {
    cwd, env, detached: process.platform !== "win32",
    stdio: [pipeStdin ? "pipe" : "ignore", "pipe", "pipe"],
  });
  if (silent) {
    child.stdout?.resume();
    child.stderr?.resume();
  }
  let killTimer: NodeJS.Timeout | undefined;
  function kill(groupSignal: NodeJS.Signals) {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(groupSignal);
      else process.kill(-child.pid, groupSignal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error("Could not signal CLI process");
    }
  }
  const abort = () => {
    kill("SIGTERM");
    killTimer = setTimeout(() => kill("SIGKILL"), 2000);
    killTimer.unref();
  };
  signal.addEventListener("abort", abort, { once: true });
  const closed = new Promise<{ code: number | null; error?: Error }>(resolve => {
    let error: Error | undefined;
    child.on("error", cause => { error = cause; });
    child.once("close", code => {
      signal.removeEventListener("abort", abort);
      if (killTimer) {
        clearTimeout(killTimer);
        kill("SIGKILL");
      }
      resolve({ code, error });
    });
  });
  return { child, closed };
}

class Parser {
  private snapshots = new Map<string, string>();
  private agyStepTextLen = new Map<number, number>();
  private adoptedScheduleSteps = new Set<number>();
  private streamedText = false;
  private streamedThinking = false;
  private hasClaudeAnswerText = false;
  failure?: string;
  progressed = false;
  adoptedSchedule = false;
  adoptedScheduleSummary = "";
  agyFinalReplyDone = false;
  lastEventWasActivity = false;
  onClaudeTurnActivity?: () => void;
  onClaudeBgTasksChanged?: (tasks: Array<{ task_id?: string }>) => void;
  onClaudeBgTaskEvent?: (kind: "started" | "ended", taskId: string) => void;
  onClaudeUserReplay?: () => void;
  onClaudeResult?: (isError: boolean) => void;

  resetClaudeTurnFlags() {
    this.streamedText = false;
    this.streamedThinking = false;
    this.hasClaudeAnswerText = false;
    this.failure = undefined;
  }

  constructor(private run: Run) {}

  private session(value: unknown) {
    if (typeof value !== "string" || !value || value.startsWith("-") || value.includes("\0") ||
        value === this.run.pendingSession) return;
    saveRunSession(this.run, value);
    this.run.pendingSession = value;
  }

  private text(type: "text_delta" | "thinking_delta", delta: unknown, segmentStart = false) {
    if (typeof delta !== "string" || !delta) return;
    this.progressed = true;
    appendRunDelta(this.run, type, delta, segmentStart);
  }

  private tool(tool: ToolEvent) {
    this.progressed = true;
    applyToolToRun(this.run, tool);
  }

  private usage(values: MessageUsage) {
    applyRunUsage(this.run, values);
  }

  // CLI event formats are external and may add event types or fields.
  read(line: string) {
    this.lastEventWasActivity = false;
    if (this.run.controller.signal.aborted) return;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    if (!value || typeof value !== "object") return;
    switch (this.run.engine) {
      case "codex": this.codex(value); break;
      case "agy": this.agy(value); break;
      case "claude": this.claude(value); break;
    }
  }

  private codex(event: JsonObject) {
    if (event.type === "thread.started") this.session(event.thread_id);
    if (event.type === "turn.completed") {
      this.failure = undefined;
      this.usage(tokenUsage(event.usage));
    }
    if (event.type === "turn.failed") this.failure = asText(event.error?.message) || "Codex turn failed";
    if (event.type === "error") this.failure = asText(event.message) || "Codex reported an error";
    const item = event.item;
    if (!item || !["item.started", "item.updated", "item.completed"].includes(event.type)) return;
    const id = String(item.id ?? item.type);
    if (item.type === "agent_message" || item.type === "reasoning") {
      if (typeof item.text !== "string") return;
      const previous = this.snapshots.get(id) ?? "";
      if (item.text.startsWith(previous)) {
        this.snapshots.set(id, item.text);
        this.text(item.type === "agent_message" ? "text_delta" : "thinking_delta", item.text.slice(previous.length));
      }
      return;
    }
    const complete = event.type === "item.completed" || ["completed", "failed", "declined"].includes(item.status);
    const status = item.status === "failed" || item.status === "declined" ||
      (typeof item.exit_code === "number" && item.exit_code !== 0) ? "error" : complete ? "done" : "running";
    if (item.type === "command_execution") {
      this.tool({ id, title: asText(item.command) || "Command", kind: "command", status,
        output: asText(item.aggregated_output) });
    }
    if (item.type === "file_change") {
      const changes = Array.isArray(item.changes) ? item.changes.map((change: JsonObject) => change?.path).filter(Boolean) : [];
      this.tool({ id, title: changes.join(", ") || "File change", kind: "file", status });
    }
  }

  private agy(event: JsonObject) {
    if (event.event === "init") this.session(event.conversation_id);
    if (event.event === "step_update" && event.step_update) {
      const step = event.step_update;
      const stepIdx = Number(step.step_index ?? -1);
      if (step.step_type === "agent_response") {
        if (typeof step.text_delta === "string" && step.text_delta) {
          this.text("text_delta", step.text_delta);
          this.agyStepTextLen.set(stepIdx, (this.agyStepTextLen.get(stepIdx) || 0) + step.text_delta.length);
          this.agyFinalReplyDone = false;
          this.lastEventWasActivity = true;
        }
        if (step.state === "DONE") {
          const stepChars = this.agyStepTextLen.get(stepIdx) || 0;
          // Only mark final reply done if this agent_response actually emitted user-facing text
          // (intermediate tool-calling planner steps emit DONE with 0 text chars and must NOT trigger release!).
          if (stepChars > 0 && this.run.assistant.content.trim().length > 0) {
            this.agyFinalReplyDone = true;
          }
        }
      }
      if (typeof step.thinking_delta === "string" && step.thinking_delta) {
        this.text("thinking_delta", step.thinking_delta);
        this.agyFinalReplyDone = false;
        this.lastEventWasActivity = true;
      }
      if (step.step_type && !["user_input", "agent_response"].includes(step.step_type)) {
        const info = step.tool_info && typeof step.tool_info === "object" ? step.tool_info : undefined;
        const name = asText(step.tool_name) || asText(info?.name) || String(step.step_type);
        const params = info?.parameters && typeof info.parameters === "object" ? info.parameters : undefined;

        // Native adapter for AGY's built-in `schedule` tool: hand off timer to Research Studio's persistent scheduler
        let isAdoptedScheduleStep = false;
        if (name === "schedule") {
          if (params && (step.state === "DONE" || step.state === "ACTIVE") && !this.adoptedScheduleSteps.has(stepIdx)) {
            try {
              const adopted = adoptAgySchedule(
                this.run.user.username,
                this.run.threadId,
                {
                  DurationSeconds: typeof params.DurationSeconds === "number" ? params.DurationSeconds : undefined,
                  CronExpression: typeof params.CronExpression === "string" ? params.CronExpression : undefined,
                  Prompt: typeof params.Prompt === "string" ? params.Prompt : undefined,
                },
                this.run.engine,
                this.run.model
              );
              if (adopted) {
                this.adoptedScheduleSteps.add(stepIdx);
                this.adoptedSchedule = true;
                this.adoptedScheduleSummary = adopted.oneShot
                  ? `${adopted.intervalSeconds ?? adopted.intervalMinutes * 60}秒后单次提醒`
                  : `每 ${adopted.intervalMinutes} 分钟定时巡检`;
              }
            } catch {
              // ignore adoption error
            }
          }
          if (this.adoptedSchedule) {
            isAdoptedScheduleStep = true;
          }
        }

        // Any non-schedule tool activity means AGY is still actively working on this turn
        if (!isAdoptedScheduleStep) {
          this.agyFinalReplyDone = false;
          this.lastEventWasActivity = true;
        }

        let detail = "";
        let kind: ToolEvent["kind"] = "tool";
        if (isAdoptedScheduleStep) {
          detail = `已交由后台接管 (${this.adoptedScheduleSummary || "定时巡检"})`;
        } else if (name === "run_command" || name === "execute_command") {
          kind = "command";
          const cmd = asText(params?.CommandLine ?? params?.command);
          if (cmd) detail = cmd.replace(/\s+/g, " ").trim().slice(0, 90);
        } else if (/file|dir|edit|replace|write|read|view/i.test(name)) {
          kind = "file";
          const fp = asText(params?.Path ?? params?.TargetFile ?? params?.AbsolutePath ?? params?.DirectoryPath ?? params?.path);
          if (fp) detail = fp.split("/").slice(-2).join("/");
        }
        const title = detail ? `${name}: ${detail}` : name;
        const inputText = params
          ? (kind === "command" && typeof params.CommandLine === "string"
              ? params.CommandLine
              : JSON.stringify(params, null, 2))
          : asText(step.input);
        const outputText = isAdoptedScheduleStep
          ? `已自动交由 Research Studio 后台持久化巡检接管（${this.adoptedScheduleSummary || "定时巡检"}），本轮回复完成后不会阻塞，到点将在当前对话自动汇报。`
          : asText(info?.output ?? step.output);
        this.tool({
          id: String(step.step_index),
          title,
          kind,
          status: isAdoptedScheduleStep
            ? "done"
            : step.state === "DONE"
              ? "done"
              : step.state === "ERROR"
                ? "error"
                : "running",
          input: inputText,
          output: outputText,
        });
      }
      if (step.usage) this.usage(tokenUsage(step.usage));
    }
    if (event.event === "result" && event.result) {
      const result = event.result;
      this.session(result.conversation_id);
      if (result.status === "ERROR") this.failure = asText(result.error) || asText(result.response) || "Antigravity run failed";
      else if (!this.run.assistant.content) this.text("text_delta", result.response);
      this.usage(tokenUsage(result.usage));
    }
  }

  private claude(event: JsonObject) {
    const isSubagent = Boolean(event.parent_tool_use_id);
    if (event.type === "system" && event.subtype === "init") {
      this.onClaudeTurnActivity?.();
      this.session(event.session_id);
      if (
        typeof event.model === "string" &&
        event.model &&
        (!this.run.assistant.model ||
          ["default", "opus", "sonnet", "haiku", "fable"].includes(this.run.assistant.model))
      ) {
        this.run.assistant.model = event.model;
      }
    }
    if (event.type === "system" && event.subtype === "status" && event.status === "requesting") {
      this.onClaudeTurnActivity?.();
    }
    if (event.type === "system" && event.subtype === "background_tasks_changed" && Array.isArray(event.tasks)) {
      this.onClaudeBgTasksChanged?.(event.tasks);
    }
    if (
      event.type === "system" &&
      event.subtype === "task_started" &&
      event.is_backgrounded === true &&
      typeof event.task_id === "string" &&
      event.task_id
    ) {
      this.onClaudeBgTaskEvent?.("started", event.task_id);
    }
    if (
      event.type === "system" &&
      event.subtype === "task_notification" &&
      typeof event.task_id === "string" &&
      event.task_id
    ) {
      this.onClaudeBgTaskEvent?.("ended", event.task_id);
    }
    if (
      event.type === "system" &&
      event.subtype === "task_updated" &&
      typeof event.task_id === "string" &&
      event.task_id &&
      ["completed", "failed", "stopped", "killed", "cancelled"].includes(String(event.patch?.status || ""))
    ) {
      this.onClaudeBgTaskEvent?.("ended", event.task_id);
    }
    if (event.type === "rate_limit_event" && event.rate_limit_info && typeof event.rate_limit_info === "object") {
      persistClaudeRateLimit(event.rate_limit_info, event.written_at);
    }
    if (event.type === "stream_event" && !isSubagent) {
      this.onClaudeTurnActivity?.();
      const stream = event.event;
      if (stream?.type === "message_start") {
        this.streamedText = false;
        this.streamedThinking = false;
      }
      if (stream?.type === "content_block_delta" && stream.delta?.type === "text_delta") {
        const first = !this.streamedText;
        if (stream.delta.text) {
          this.streamedText = true;
          this.hasClaudeAnswerText = true;
        }
        this.text("text_delta", stream.delta.text, first);
      }
      if (stream?.type === "content_block_delta" && stream.delta?.type === "thinking_delta") {
        const first = !this.streamedThinking;
        this.streamedThinking ||= Boolean(stream.delta.thinking);
        this.text("thinking_delta", stream.delta.thinking, first);
      }
    }
    if (event.type === "assistant" && !isSubagent) {
      this.onClaudeTurnActivity?.();
    }
    if (event.type === "user" && event.isReplay === true) {
      this.onClaudeUserReplay?.();
    }
    const blocks = event.message?.content;
    if (Array.isArray(blocks)) {
      for (const block of blocks) {
        if (!block || typeof block !== "object") continue;
        if (event.type === "assistant") {
          if (block.type === "tool_use") {
            const baseTitle = asText(block.name) || "Tool";
            this.tool({
              id: String(block.id),
              title: isSubagent ? `[Subagent] ${baseTitle}` : baseTitle,
              kind: "tool",
              status: "running",
              input: asText(block.input),
            });
          }
          if (!isSubagent && block.type === "text" && !this.streamedText) {
            if (block.text) this.hasClaudeAnswerText = true;
            this.text("text_delta", block.text, true);
          }
          if (!isSubagent && block.type === "thinking" && !this.streamedThinking) {
            this.text("thinking_delta", block.thinking, true);
          }
        }
        if (event.type === "user" && block.type === "tool_result") {
          const hit = findToolInRun(this.run, String(block.tool_use_id));
          if (hit) this.tool({ ...hit.tool, output: asText(block.content), status: block.is_error ? "error" : "done" });
        }
      }
      if (event.type === "assistant" && !isSubagent) {
        this.streamedText = false;
        this.streamedThinking = false;
      }
    }
    if (event.type === "result") {
      this.session(event.session_id);
      const isErr = Boolean(event.is_error || String(event.subtype).startsWith("error"));
      if (isErr) {
        this.failure = asText(event.errors ?? event.result) || "Claude run failed";
      } else if (!this.hasClaudeAnswerText && event.result) {
        this.text("text_delta", event.result, true);
        this.hasClaudeAnswerText = true;
      }
      this.usage({ ...tokenUsage(event.usage), costUsd: event.total_cost_usd, durationMs: event.duration_ms });
      this.onClaudeResult?.(isErr);
    }
  }
}

// Validate individual values as they enter the shared message types.
type JsonObject = Record<string, any>;
function persistClaudeRateLimit(info: JsonObject, writtenAt?: unknown) {
  try {
    const windows: Record<string, { utilization: number; resetsAt?: number; status?: string }> = {};
    if (info.unifiedWindows && typeof info.unifiedWindows === "object") {
      for (const [k, raw] of Object.entries(info.unifiedWindows)) {
        const w = raw as JsonObject;
        if (w && typeof w.utilization === "number" && Number.isFinite(w.utilization)) {
          windows[k] = {
            utilization: w.utilization,
            resetsAt: typeof w.resetsAt === "number" ? w.resetsAt : undefined,
            status: typeof w.status === "string" ? w.status : undefined,
          };
        }
      }
    } else if (typeof info.utilization === "number" && Number.isFinite(info.utilization)) {
      const key = typeof info.rateLimitType === "string" && info.rateLimitType ? info.rateLimitType : "five_hour";
      windows[key] = {
        utilization: info.utilization,
        resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : undefined,
        status: typeof info.status === "string" ? info.status : undefined,
      };
    }
    if (Object.keys(windows).length === 0) return;
    const target = path.join(dataDir, "claude_quota.json");
    const tmp = `${target}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify(
        {
          updatedAt: typeof writtenAt === "string" && writtenAt ? writtenAt : new Date().toISOString(),
          status: typeof info.status === "string" ? info.status : "allowed",
          windows,
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
    renameSync(tmp, target);
  } catch {
    // ignore quota persistence error
  }
}
function asText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value !== undefined && value !== null) return JSON.stringify(value);
}
function trimToolText(text: string | undefined, maxLen: number): string | undefined {
  if (!text || text.length <= maxLen) return text;
  const head = Math.floor(maxLen * 0.45);
  const tail = maxLen - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n... [已省略 ${omitted} 字符] ...\n${text.slice(-tail)}`;
}
function tokenUsage(usage?: JsonObject): MessageUsage {
  return {
    inputTokens: usage?.input_tokens ?? usage?.inputTokens ?? usage?.input_token_count,
    outputTokens: usage?.output_tokens ?? usage?.outputTokens ?? usage?.output_token_count,
    costUsd: usage?.cost_usd ?? usage?.costUsd,
  };
}

function readAgyTranscriptLines(conversationId: string): JsonObject[] {
  const logsDir = path.join(homedir(), ".gemini", "antigravity-cli", "brain", conversationId, ".system_generated", "logs");
  const fullPath = path.join(logsDir, "transcript_full.jsonl");
  const compactPath = path.join(logsDir, "transcript.jsonl");
  const filePath = existsSync(fullPath) ? fullPath : existsSync(compactPath) ? compactPath : undefined;
  if (!filePath) return [];
  const raw = readFileSync(filePath, "utf8");
  const items: JsonObject[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") items.push(parsed);
    } catch {
      // skip malformed line
    }
  }
  return items;
}

function harvestAgyTurnAfterSchedule(
  conversationId: string,
  run: Run,
  parser: Parser,
): { shouldRelease: boolean; replyText: string; extraUsage?: MessageUsage } {
  const entries = readAgyTranscriptLines(conversationId);
  if (!entries.length) {
    return { shouldRelease: parser.adoptedSchedule, replyText: "" };
  }
  // Find the last USER_INPUT step (start of the current turn; tasks from prior CLI invocations are already dead)
  let startIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].type === "USER_INPUT") {
      startIdx = i;
      break;
    }
  }
  const turnEntries = startIdx >= 0 ? entries.slice(startIdx + 1) : entries;

  // transcript_full.jsonl is append-only: when a background task finishes, AGY does NOT mutate the
  // original status="RUNNING" line — it appends a SYSTEM_MESSAGE reporting the finished task id.
  // Subtract all finished/cancelled/killed task ids before checking whether any non-schedule task is still alive.
  const finishedTaskIds = new Set<string>();
  for (const e of turnEntries) {
    const c = typeof e.content === "string" ? e.content : "";
    if (c) {
      for (const m of c.matchAll(/Task id "([^"]+)"\s+(?:finished|failed|cancelled|canceled|killed|stopped)/gi)) {
        if (m[1]) finishedTaskIds.add(m[1]);
      }
      if (/finished with result:|cancelled|canceled|killed|stopped|exited/i.test(c)) {
        for (const m of c.matchAll(/sender=([^\s]+)/g)) {
          if (m[1]) finishedTaskIds.add(m[1]);
        }
      }
    }
    if (e.type === "PLANNER_RESPONSE" && Array.isArray(e.tool_calls)) {
      for (const tc of e.tool_calls) {
        if (tc?.name === "manage_task" && tc?.args?.Action === "kill" && typeof tc?.args?.TaskId === "string") {
          finishedTaskIds.add(tc.args.TaskId);
        }
      }
    }
  }

  const activeTurnTasks = turnEntries.filter((e) => {
    if (e.status !== "RUNNING") return false;
    const c = typeof e.content === "string" ? e.content : "";
    const tidMatch = /with task id:\s*([^\s]+)/i.exec(c);
    if (tidMatch?.[1] && finishedTaskIds.has(tidMatch[1])) return false;
    return true;
  });

  const hasScheduleRunning = activeTurnTasks.some((e) => {
    const c = typeof e.content === "string" ? e.content : "";
    return /Task Description:\s*(Timer|Cron):/i.test(c);
  });
  const hasNonScheduleRunning = activeTurnTasks.some((e) => {
    const c = typeof e.content === "string" ? e.content : "";
    return !/Task Description:\s*(Timer|Cron):/i.test(c);
  });

  if (hasNonScheduleRunning) {
    return { shouldRelease: false, replyText: "" };
  }
  if (!parser.adoptedSchedule && !hasScheduleRunning) {
    return { shouldRelease: false, replyText: "" };
  }

  // Fallback adoption: if AGY's stream-json stdout was head-of-line blocked before emitting the latest
  // `schedule` tool call, adopt the newest `schedule` call directly from transcript_full.jsonl.
  let latestScheduleArgs: JsonObject | undefined;
  for (let i = turnEntries.length - 1; i >= 0; i--) {
    const e = turnEntries[i];
    if (e.type === "PLANNER_RESPONSE" && Array.isArray(e.tool_calls)) {
      for (let k = e.tool_calls.length - 1; k >= 0; k--) {
        const tc = e.tool_calls[k];
        if (tc?.name === "schedule" && tc?.args && typeof tc.args === "object") {
          latestScheduleArgs = tc.args;
          break;
        }
      }
      if (latestScheduleArgs) break;
    }
  }
  if (latestScheduleArgs) {
    try {
      const adopted = adoptAgySchedule(
        run.user.username,
        run.threadId,
        {
          DurationSeconds: typeof latestScheduleArgs.DurationSeconds === "number" ? latestScheduleArgs.DurationSeconds : undefined,
          CronExpression: typeof latestScheduleArgs.CronExpression === "string" ? latestScheduleArgs.CronExpression : undefined,
          Prompt: typeof latestScheduleArgs.Prompt === "string" ? latestScheduleArgs.Prompt : undefined,
        },
        run.engine,
        run.model
      );
      if (adopted) {
        parser.adoptedSchedule = true;
        parser.adoptedScheduleSummary = adopted.oneShot
          ? `${adopted.intervalSeconds ?? adopted.intervalMinutes * 60}秒后单次提醒`
          : `每 ${adopted.intervalMinutes} 分钟定时巡检`;
      }
    } catch {
      // ignore fallback adoption error
    }
  }

  // Collect usage and the final user-facing PLANNER_RESPONSE text for this turn
  let inputTokens = 0;
  let outputTokens = 0;
  let lastNonEmptyReply = "";
  const trailingReplies: string[] = [];
  let hitNonPlannerFromEnd = false;

  for (let i = turnEntries.length - 1; i >= 0; i--) {
    const e = turnEntries[i];
    if (e.type === "PLANNER_RESPONSE") {
      if (typeof e.input_tokens === "number") inputTokens += e.input_tokens;
      if (typeof e.output_tokens === "number") outputTokens += e.output_tokens;
      const text = typeof e.content === "string" ? e.content.trim() : "";
      if (text) {
        if (!lastNonEmptyReply) lastNonEmptyReply = text;
        if (!hitNonPlannerFromEnd) trailingReplies.unshift(text);
      }
    } else if (trailingReplies.length > 0) {
      hitNonPlannerFromEnd = true;
    }
  }

  const finalReplyText = trailingReplies.length > 0 ? trailingReplies.join("\n\n") : lastNonEmptyReply;
  const extraUsage: MessageUsage | undefined =
    inputTokens > 0 || outputTokens > 0 ? { inputTokens, outputTokens } : undefined;

  return {
    shouldRelease: true,
    replyText: finalReplyText,
    extraUsage,
  };
}

async function readOutput(child: ChildProcess, parser: Parser) {
  if (!child.stdout) return;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  for await (const line of lines) parser.read(line);
}

function findToolInRun(run: Run, toolId: string): { owner: Message; tool: ToolEvent } | undefined {
  const curHit = run.assistant.tools?.find(t => t.id === toolId);
  if (curHit) return { owner: run.assistant, tool: curHit };
  for (let i = run.priorAssistants.length - 1; i >= 0; i--) {
    const prior = run.priorAssistants[i];
    const hit = prior.tools?.find(t => t.id === toolId);
    if (hit) return { owner: prior, tool: hit };
  }
  return undefined;
}

function applyToolToRun(run: Run, tool: ToolEvent) {
  const bounded: ToolEvent = {
    ...tool,
    title: compactToolTitle(tool.title) || "Tool",
    input: trimToolText(tool.input, 2400),
    output: trimToolText(tool.output, 4000),
  };
  const existing = findToolInRun(run, bounded.id);
  const targetMsg = existing ? existing.owner : run.assistant;
  const tools = targetMsg.tools ??= [];
  const index = tools.findIndex(entry => entry.id === bounded.id);
  if (index === -1) tools.push(bounded);
  else tools[index] = { ...tools[index], ...bounded };
  emit(run, { type: "tool_event", tool: index === -1 ? bounded : tools[index], messageId: targetMsg.id });
}

function paragraphBreakOn(existing: string, delta: string): string {
  if (!existing || !/\S/.test(existing) || !delta) return "";
  const tail = existing.slice(-4).replace(/\r\n/g, "\n");
  const head = delta.slice(0, 4).replace(/\r\n/g, "\n");
  const trailing = tail.endsWith("\n\n") ? 2 : tail.endsWith("\n") ? 1 : 0;
  const leading = head.startsWith("\n\n") ? 2 : head.startsWith("\n") ? 1 : 0;
  const needed = 2 - (trailing + leading);
  return needed > 0 ? "\n".repeat(needed) : "";
}

function appendRunDelta(
  run: Run,
  type: "text_delta" | "thinking_delta",
  delta: string,
  segmentStart = false,
) {
  if (!delta) return;
  const existing = type === "text_delta" ? run.assistant.content : (run.assistant.thinking ?? "");
  const sep = segmentStart ? paragraphBreakOn(existing, delta) : "";
  const combined = sep + delta;
  if (type === "text_delta") {
    run.assistant.content += combined;
  } else {
    run.assistant.thinking = (run.assistant.thinking ?? "") + combined;
  }
  emit(run, { type, delta: combined, messageId: run.assistant.id });
}

function applyRunUsage(run: Run, values: MessageUsage) {
  const usage = { ...run.assistant.usage };
  for (const key of ["inputTokens", "outputTokens", "costUsd", "durationMs"] as const) {
    const value = values[key];
    if (typeof value === "number" && Number.isFinite(value)) usage[key] = value;
  }
  if (Object.keys(usage).length) {
    run.assistant.usage = usage;
    emit(run, { type: "usage", usage, messageId: run.assistant.id });
  }
}

function registerRunSteerHandler(run: Run, handler: (text: string) => Promise<void>) {
  run.steerClosed = false;
  run.steerHandler = handler;
  if (run.pendingSteers.length > 0) {
    const queued = run.pendingSteers.splice(0, run.pendingSteers.length);
    void (async () => {
      for (const item of queued) {
        if (run.steerClosed || run.controller.signal.aborted) break;
        try {
          await handler(item);
        } catch (err) {
          console.error(`[steer] failed to flush queued mid-run message on ${run.id}:`, err);
        }
      }
    })();
  }
}

function saveRunSession(run: Run, value: string) {
  const thread = ownedThread(run.user.username, run.threadId);
  if (thread.engineSessions[run.engine] !== value) {
    thread.engineSessions[run.engine] = value;
    saveThread(thread);
  }
}

function liveSinkForRun(run: Run): LiveEngineSink {
  return {
    user: run.user,
    threadId: run.threadId,
    engine: run.engine,
    mode: run.mode,
    model: run.model,
    effort: run.effort,
    get assistant() {
      return run.assistant;
    },
    controller: run.controller,
    get pendingSession() {
      return run.pendingSession;
    },
    set pendingSession(val: string | undefined) {
      run.pendingSession = val;
    },
    onSession: (value) => saveRunSession(run, value),
    onText: (delta, segmentStart) => appendRunDelta(run, "text_delta", delta, segmentStart),
    onThinking: (delta, segmentStart) => appendRunDelta(run, "thinking_delta", delta, segmentStart),
    onTool: (tool) => applyToolToRun(run, tool),
    onUsage: (usage) => applyRunUsage(run, usage),
    onSteerReady: (handler) => registerRunSteerHandler(run, handler),
    onSteerClosing: () => {
      run.steerClosed = true;
      run.steerHandler = undefined;
    },
    harvestAgySchedule: (convId, adoptedAlready) => {
      const dummyParser = new Parser(run);
      dummyParser.adoptedSchedule = adoptedAlready;
      const res = harvestAgyTurnAfterSchedule(convId, run, dummyParser);
      return {
        ...res,
        adoptedSummary: dummyParser.adoptedScheduleSummary || undefined,
      };
    },
  };
}

async function attemptClaudeStreamJson(
  run: Run,
  cwd: string,
  prompt: string,
  session?: string,
): Promise<{ progressed: boolean; error?: string; launchFailed: boolean }> {
  const startedAtMs = Date.now();
  const parser = new Parser(run);
  const procController = new AbortController();
  const onParentAbort = () => procController.abort();
  run.controller.signal.addEventListener("abort", onParentAbort, { once: true });

  const args = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--replay-user-messages",
    ...(run.mode === "plan" ? ["--permission-mode", "plan"] : ["--dangerously-skip-permissions"]),
    ...(run.model && run.model !== "default" ? ["--model", run.model] : []),
    ...(run.effort ? ["--effort", run.effort] : []),
    ...(session ? ["--resume", session] : []),
  ];

  const { child, closed } = launch(
    "claude",
    args,
    cwd,
    procController.signal,
    false,
    {
      RS_INTERNAL_URL: `http://127.0.0.1:${port}`,
      RS_INTERNAL_TOKEN: internalTokenFor(run.user.username),
      RS_OWNER: run.user.username,
      RS_THREAD_ID: run.threadId,
      RS_ENGINE: "claude",
      RS_MODEL: run.model,
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: CLAUDE_PRINT_BG_WAIT_CEILING_MS,
    },
    true,
  );
  child.stdin?.on("error", () => {});

  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });

  const activeBgTasks = new Set<string>();
  let hasAuthoritativeBgList = false;
  let authoritativeBgCount = 0;
  let unreplayedUserMsgs = 0;
  let replayCount = 0;
  let turnInFlight = false;
  let stdinClosing = false;
  let bgDrainCloseTimer: NodeJS.Timeout | undefined;

  const activeBgCount = () =>
    hasAuthoritativeBgList ? authoritativeBgCount : activeBgTasks.size;

  const clearBgDrainTimer = () => {
    if (bgDrainCloseTimer) {
      clearTimeout(bgDrainCloseTimer);
      bgDrainCloseTimer = undefined;
    }
  };

  const closeClaudeStdin = () => {
    clearBgDrainTimer();
    if (stdinClosing) return;
    stdinClosing = true;
    run.steerClosed = true;
    run.steerHandler = undefined;
    try {
      child.stdin?.end();
    } catch {
      // ignore
    }
  };

  const scheduleBgDrainCloseIfIdle = () => {
    clearBgDrainTimer();
    if (stdinClosing || turnInFlight || unreplayedUserMsgs > 0 || activeBgCount() > 0) return;
    bgDrainCloseTimer = setTimeout(() => {
      bgDrainCloseTimer = undefined;
      if (!stdinClosing && !turnInFlight && unreplayedUserMsgs <= 0 && activeBgCount() <= 0) {
        closeClaudeStdin();
      }
    }, 4000);
    bgDrainCloseTimer.unref();
  };

  const writeUserMessage = (text: string) => {
    if (stdinClosing || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error("RUN_CLOSING");
    }
    clearBgDrainTimer();
    turnInFlight = true;
    unreplayedUserMsgs += 1;
    const line = JSON.stringify({ type: "user", message: { role: "user", content: text } });
    child.stdin.write(`${line}\n`);
  };

  parser.onClaudeTurnActivity = () => {
    clearBgDrainTimer();
    turnInFlight = true;
  };

  parser.onClaudeBgTasksChanged = (tasks) => {
    hasAuthoritativeBgList = true;
    authoritativeBgCount = tasks.length;
    activeBgTasks.clear();
    for (const t of tasks) {
      if (typeof t?.task_id === "string" && t.task_id) activeBgTasks.add(t.task_id);
    }
    if (authoritativeBgCount > 0) {
      clearBgDrainTimer();
    } else {
      scheduleBgDrainCloseIfIdle();
    }
  };

  parser.onClaudeBgTaskEvent = (kind, taskId) => {
    if (kind === "started") {
      activeBgTasks.add(taskId);
      clearBgDrainTimer();
    } else {
      activeBgTasks.delete(taskId);
      if (!hasAuthoritativeBgList) scheduleBgDrainCloseIfIdle();
    }
  };

  parser.onClaudeUserReplay = () => {
    unreplayedUserMsgs = Math.max(0, unreplayedUserMsgs - 1);
    replayCount += 1;
    clearBgDrainTimer();
    turnInFlight = true;
    if (replayCount > 1) {
      parser.resetClaudeTurnFlags();
    }
  };

  parser.onClaudeResult = (isError: boolean) => {
    turnInFlight = false;
    if (isError || (unreplayedUserMsgs <= 0 && activeBgCount() <= 0)) {
      closeClaudeStdin();
    } else {
      parser.resetClaudeTurnFlags();
    }
  };

  try {
    writeUserMessage(prompt);
    registerRunSteerHandler(run, async (followUpText: string) => {
      writeUserMessage(followUpText);
    });
  } catch {
    // spawn failure will surface via `closed`
  }

  const output = readOutput(child, parser).then(() => undefined, cause => cause as Error);
  const [{ code, error }, outputError] = await Promise.all([closed, output]);
  clearBgDrainTimer();
  stdinClosing = true;
  run.steerClosed = true;
  run.steerHandler = undefined;
  run.controller.signal.removeEventListener("abort", onParentAbort);

  const wallMs = Date.now() - startedAtMs;
  const prevMs = run.assistant.usage?.durationMs ?? 0;
  if (wallMs > prevMs) {
    applyRunUsage(run, { durationMs: wallMs });
  }
  if (outputError) throw outputError;
  return {
    progressed: parser.progressed,
    error: error
      ? `Could not start claude: ${(error as NodeJS.ErrnoException).code ?? "spawn failed"}`
      : parser.failure || (code !== 0 ? stderr.trim() || `claude exited with status ${code ?? "unknown"}` : undefined),
    launchFailed: Boolean(error),
  };
}

async function execute(run: Run) {
  try {
    const cwd = projectDirectory(run.user, run.projectPath);
    const thread = ownedThread(run.user.username, run.threadId);
    const userMessage = thread.messages.findLast(m => m.role === "user");
    attachmentsFor(run.user, cwd, userMessage?.attachments);
    if (run.status === "queued") {
      const assistant = thread.messages.find(message => message.id === run.assistant.id);
      if (assistant) {
        assistant.status = "running";
        saveThread(thread);
      }
      setStatus(run, "running");
    }
    if (run.engine !== "codex" && process.platform === "darwin" && keychainPassword) {
      await launch("/usr/bin/security", ["unlock-keychain", "-p", keychainPassword,
        path.join(homedir(), "Library/Keychains/login.keychain-db")], cwd, run.controller.signal, true).closed;
    }
    const liveSink = liveSinkForRun(run);
    let result: { progressed: boolean; error?: string; launchFailed: boolean };
    if (run.engine === "codex") {
      run.steerClosed = false;
      result = await attemptCodexAppServer(launch, liveSink, cwd, run.prompt, run.session);
      // Do not repeat commands or other tool effects after a turn has begun.
      if (run.session && result.error && !result.progressed && !result.launchFailed &&
          !run.controller.signal.aborted) {
        run.pendingSession = undefined;
        run.steerClosed = false;
        result = await attemptCodexAppServer(launch, liveSink, cwd, run.handoffPrompt, undefined);
      }
    } else if (run.engine === "agy") {
      result = await attemptAgyAcp(launch, liveSink, cwd, run.prompt, run.handoffPrompt, run.session);
    } else {
      result = await attemptClaudeStreamJson(run, cwd, run.prompt, run.session);
    }
    if (!run.controller.signal.aborted) finish(run, result.error ? "error" : "done", result.error);
  } catch (error) {
    if (!run.controller.signal.aborted) {
      finish(run, "error", error instanceof Error ? error.message : "Run failed");
    }
  }
}
