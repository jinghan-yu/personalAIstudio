import { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { internalTokenFor, port } from "./config";
import { adoptAgySchedule } from "./scheduler";
import { compactToolTitle } from "./store";
import { EngineId, Message, MessageUsage, Mode, ToolEvent, UserInfo } from "./types";

type JsonObject = Record<string, any>;

export interface LiveEngineSink {
  user: UserInfo;
  threadId: string;
  engine: EngineId;
  mode: Mode;
  model?: string;
  effort?: string;
  readonly assistant: Message;
  controller: AbortController;
  pendingSession?: string;
  disableScheduleAdopt?: boolean;
  onSession: (sessionId: string) => void;
  onText: (delta: string, segmentStart?: boolean) => void;
  onThinking: (delta: string, segmentStart?: boolean) => void;
  onTool: (tool: ToolEvent) => void;
  onUsage: (usage: MessageUsage) => void;
  onSteerReady?: (handler: (text: string) => Promise<void>) => void;
  onSteerClosing?: () => void;
  harvestAgySchedule?: (convId: string, adoptedAlready: boolean) => {
    shouldRelease: boolean;
    replyText: string;
    extraUsage?: MessageUsage;
    adoptedSummary?: string;
  };
}

export type LaunchFn = (
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  silent?: boolean,
  extraEnv?: Record<string, string | undefined>,
  pipeStdin?: boolean,
) => { child: ChildProcess; closed: Promise<{ code: number | null; error?: Error }> };

function asText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value !== undefined && value !== null) return JSON.stringify(value);
}

class JsonRpcStdio {
  private nextId = 1;
  private pending = new Map<number, { resolve: (val: any) => void; reject: (err: Error) => void; timer?: NodeJS.Timeout }>();
  private closed = false;
  private notifHandler?: (method: string, params: JsonObject) => void;
  private serverReqHandler?: (id: any, method: string, params: JsonObject) => unknown;

  constructor(private child: ChildProcess) {
    this.child.stdin?.on("error", () => {});
  }

  onNotification(fn: (method: string, params: JsonObject) => void) {
    this.notifHandler = fn;
  }

  onServerRequest(fn: (id: any, method: string, params: JsonObject) => unknown) {
    this.serverReqHandler = fn;
  }

  sendRaw(obj: JsonObject): boolean {
    if (this.closed || !this.child.stdin || this.child.stdin.destroyed || this.child.stdin.writableEnded) {
      return false;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  notify(method: string, params?: JsonObject) {
    const msg: JsonObject = { jsonrpc: "2.0", method };
    if (params !== undefined) msg.params = params;
    this.sendRaw(msg);
  }

  call(method: string, params?: JsonObject, timeoutMs = 30_000): { id: number; promise: Promise<any> } {
    const id = this.nextId++;
    const promise = new Promise<any>((resolve, reject) => {
      if (this.closed) {
        reject(new Error(`RPC channel closed before ${method}`));
        return;
      }
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              const entry = this.pending.get(id);
              if (entry) {
                this.pending.delete(id);
                reject(new Error(`RPC ${method} timed out`));
              }
            }, timeoutMs)
          : undefined;
      timer?.unref();
      this.pending.set(id, { resolve, reject, timer });
      const msg: JsonObject = { jsonrpc: "2.0", id, method };
      if (params !== undefined) msg.params = params;
      if (!this.sendRaw(msg)) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(new Error(`Failed to write RPC ${method}`));
      }
    });
    return { id, promise };
  }

  async consumeStdout() {
    if (!this.child.stdout) return;
    const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    for await (const raw of rl) {
      const line = raw.trim();
      if (!line) continue;
      let msg: JsonObject;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (!msg || typeof msg !== "object") continue;

      // Response to one of our requests
      if (typeof msg.id === "number" && ("result" in msg || "error" in msg) && !msg.method) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (entry.timer) clearTimeout(entry.timer);
          if (msg.error) {
            const errMsg = typeof msg.error?.message === "string" ? msg.error.message : JSON.stringify(msg.error);
            entry.reject(new Error(errMsg));
          } else {
            entry.resolve(msg.result);
          }
        }
        continue;
      }

      // Server-initiated request (expects response)
      if ("id" in msg && typeof msg.method === "string") {
        try {
          const result = this.serverReqHandler
            ? this.serverReqHandler(msg.id, msg.method, msg.params ?? {})
            : {};
          this.sendRaw({ jsonrpc: "2.0", id: msg.id, result: result ?? {} });
        } catch (err) {
          this.sendRaw({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32603, message: err instanceof Error ? err.message : "Handler error" },
          });
        }
        continue;
      }

      // Server notification
      if (typeof msg.method === "string") {
        this.notifHandler?.(msg.method, (msg.params ?? {}) as JsonObject);
      }
    }
  }

  close(reason = "RPC process closed") {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    try {
      this.child.stdin?.end();
    } catch {
      // ignore
    }
  }
}

export async function attemptCodexAppServer(
  launch: LaunchFn,
  sink: LiveEngineSink,
  cwd: string,
  prompt: string,
  session: string | undefined,
): Promise<{ progressed: boolean; error?: string; launchFailed: boolean }> {
  const startedAtMs = Date.now();
  const procController = new AbortController();
  const onParentAbort = () => {
    if (threadId && activeTurnId) {
      rpc.notify("turn/interrupt", { threadId, turnId: activeTurnId });
    }
    procController.abort();
  };
  sink.controller.signal.addEventListener("abort", onParentAbort, { once: true });

  const sandboxMode =
    sink.mode === "plan"
      ? "read-only"
      : sink.user.role === "admin"
        ? "danger-full-access"
        : "workspace-write";
  const sandboxPolicy =
    sandboxMode === "danger-full-access"
      ? { type: "dangerFullAccess" }
      : sandboxMode === "read-only"
        ? { type: "readOnly", networkAccess: false }
        : { type: "workspaceWrite", networkAccess: true };

  const { child, closed } = launch(
    "codex",
    ["app-server", "--listen", "stdio://"],
    cwd,
    procController.signal,
    false,
    {
      RS_INTERNAL_URL: `http://127.0.0.1:${port}`,
      RS_INTERNAL_TOKEN: internalTokenFor(sink.user.username),
      RS_OWNER: sink.user.username,
      RS_THREAD_ID: sink.threadId,
      RS_ENGINE: "codex",
      RS_MODEL: sink.model,
    },
    true,
  );

  const rpc = new JsonRpcStdio(child);
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });

  let progressed = false;
  let failure: string | undefined;
  let threadId = "";
  let activeTurnId = "";
  let closingDown = false;
  let turnFinished = false;
  let resolveTurnDone!: () => void;
  const turnDonePromise = new Promise<void>(resolve => {
    resolveTurnDone = resolve;
  });

  const startedAgentItems = new Set<string>();
  const startedReasoningItems = new Set<string>();
  const cmdOutputBuf = new Map<string, string>();
  const cmdTitles = new Map<string, { title: string; input?: string }>();

  const recordSession = (id: unknown) => {
    if (typeof id !== "string" || !id || id.startsWith("-") || id.includes("\0") || id === sink.pendingSession) return;
    sink.pendingSession = id;
    sink.onSession(id);
  };

  const finishTurnSignal = () => {
    if (turnFinished) return;
    turnFinished = true;
    resolveTurnDone();
  };

  rpc.onNotification((method, params) => {
    if (sink.controller.signal.aborted) return;

    if (method === "thread/started" && params.thread?.id) {
      recordSession(params.thread.id);
      return;
    }
    if (method === "turn/started" && params.turn?.id) {
      activeTurnId = String(params.turn.id);
      return;
    }
    if (method === "item/agentMessage/delta") {
      const itemId = String(params.itemId || "");
      const delta = typeof params.delta === "string" ? params.delta : "";
      if (!delta) return;
      progressed = true;
      const isFirst = itemId ? !startedAgentItems.has(itemId) : false;
      if (itemId) startedAgentItems.add(itemId);
      sink.onText(delta, isFirst);
      return;
    }
    if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
      const key = `${params.itemId || ""}:${params.summaryIndex ?? params.contentIndex ?? 0}`;
      const delta = typeof params.delta === "string" ? params.delta : "";
      if (!delta) return;
      progressed = true;
      const isFirst = !startedReasoningItems.has(key);
      startedReasoningItems.add(key);
      sink.onThinking(delta, isFirst);
      return;
    }
    if (method === "item/commandExecution/outputDelta") {
      const itemId = String(params.itemId || "");
      const delta = typeof params.delta === "string" ? params.delta : "";
      if (!itemId || !delta) return;
      progressed = true;
      const next = ((cmdOutputBuf.get(itemId) ?? "") + delta).slice(-8000);
      cmdOutputBuf.set(itemId, next);
      const meta = cmdTitles.get(itemId);
      sink.onTool({
        id: itemId,
        title: meta?.title || "Command",
        kind: "command",
        status: "running",
        ...(meta?.input ? { input: meta.input } : {}),
        output: next,
      });
      return;
    }
    if (method === "item/started" || method === "item/completed") {
      const item = params.item as JsonObject | undefined;
      if (!item || typeof item !== "object") return;
      const id = String(item.id ?? item.type ?? "");
      const completed = method === "item/completed";

      if (item.type === "agentMessage") {
        if (completed && typeof item.text === "string" && item.text && !startedAgentItems.has(id)) {
          progressed = true;
          startedAgentItems.add(id);
          sink.onText(item.text, true);
        }
        return;
      }
      if (item.type === "reasoning") {
        if (completed && !startedReasoningItems.size) {
          const text = Array.isArray(item.summary)
            ? item.summary.filter((s: unknown) => typeof s === "string").join("\n")
            : typeof item.text === "string"
              ? item.text
              : "";
          if (text) {
            progressed = true;
            sink.onThinking(text, true);
          }
        }
        return;
      }
      if (item.type === "commandExecution") {
        progressed = true;
        const rawCmd = asText(item.command) || "Command";
        const title = compactToolTitle(rawCmd) || "Command";
        const input = rawCmd.length > 180 || rawCmd.includes("\n") ? rawCmd : undefined;
        cmdTitles.set(id, { title, input });
        const failed =
          item.status === "failed" ||
          item.status === "declined" ||
          (typeof item.exitCode === "number" && item.exitCode !== 0);
        const status: ToolEvent["status"] = failed ? "error" : completed ? "done" : "running";
        const out = asText(item.aggregatedOutput) ?? cmdOutputBuf.get(id);
        sink.onTool({ id, title, kind: "command", status, input, output: out });
        if (completed) cmdOutputBuf.delete(id);
        return;
      }
      if (item.type === "fileChange") {
        progressed = true;
        const changes = Array.isArray(item.changes)
          ? item.changes.map((c: JsonObject) => c?.path).filter(Boolean)
          : [];
        const failed = item.status === "failed" || item.status === "declined";
        sink.onTool({
          id,
          title: changes.join(", ") || "File change",
          kind: "file",
          status: failed ? "error" : completed ? "done" : "running",
        });
        return;
      }
      if (item.type === "webSearch") {
        progressed = true;
        const q = asText(item.query);
        sink.onTool({
          id,
          title: q ? `WebSearch: ${compactToolTitle(q, 120)}` : "WebSearch",
          kind: "tool",
          status: completed ? "done" : "running",
        });
        return;
      }
      if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
        progressed = true;
        const name = asText(item.tool) || asText(item.name) || item.type;
        const failed = item.status === "failed" || Boolean(item.error);
        sink.onTool({
          id,
          title: compactToolTitle(name) || "Tool",
          kind: "tool",
          status: failed ? "error" : completed ? "done" : "running",
          input: asText(item.arguments),
          output: asText(item.error ?? item.result),
        });
        return;
      }
      if (item.type === "collabAgentToolCall") {
        progressed = true;
        const name = asText(item.tool) || "Subagent";
        const failed = item.status === "failed";
        sink.onTool({
          id,
          title: compactToolTitle(`Subagent: ${name}`) || "Subagent",
          kind: "tool",
          status: failed ? "error" : completed ? "done" : "running",
          input: asText(item.prompt),
        });
        return;
      }
      return;
    }
    if (method === "thread/tokenUsage/updated") {
      const total = params.tokenUsage?.total;
      if (total && typeof total === "object") {
        sink.onUsage({
          inputTokens: typeof total.inputTokens === "number" ? total.inputTokens : undefined,
          outputTokens: typeof total.outputTokens === "number" ? total.outputTokens : undefined,
        });
      }
      return;
    }
    if (method === "error") {
      if (!params.willRetry) {
        const msg = asText(params.error?.message) || asText(params.message) || "Codex reported an error";
        failure = msg;
      }
      return;
    }
    if (method === "turn/completed") {
      const turn = params.turn as JsonObject | undefined;
      const doneId = typeof turn?.id === "string" ? turn.id : "";
      if (doneId && activeTurnId && doneId !== activeTurnId) {
        return;
      }
      if (turn?.status === "failed") {
        failure = asText(turn?.error?.message) || failure || "Codex turn failed";
      } else if (turn?.status === "completed") {
        failure = undefined;
      }
      if (typeof turn?.durationMs === "number") {
        sink.onUsage({ durationMs: turn.durationMs });
      }
      finishTurnSignal();
    }
  });

  const stdoutDone = rpc.consumeStdout().catch(() => {});

  try {
    await rpc.call("initialize", {
      clientInfo: { name: "research-studio", version: "1.0.0" },
    }, 15_000).promise;
    rpc.notify("initialized");

    const commonThreadOpts: JsonObject = {
      cwd,
      approvalPolicy: "never",
      sandbox: sandboxMode,
      ...(sink.model ? { model: sink.model } : {}),
    };

    const threadResp = session
      ? await rpc.call("thread/resume", { threadId: session, ...commonThreadOpts }, 25_000).promise
      : await rpc.call("thread/start", commonThreadOpts, 25_000).promise;

    threadId = String(threadResp?.thread?.id || session || "");
    if (!threadId) throw new Error("Codex app-server did not return thread id");
    recordSession(threadId);

    const turnResp = await rpc.call("turn/start", {
      threadId,
      input: [{ type: "text", text: prompt }],
      ...(sink.model ? { model: sink.model } : {}),
      ...(sink.effort ? { effort: sink.effort } : {}),
      approvalPolicy: "never",
      sandboxPolicy,
    }, 30_000).promise;
    if (turnResp?.turn?.id) {
      activeTurnId = String(turnResp.turn.id);
    }

    // Register native mid-turn steer handler via Codex `turn/steer`
    sink.onSteerReady?.(async (followUpText: string) => {
      if (closingDown || sink.controller.signal.aborted) {
        throw new Error("RUN_CLOSING");
      }
      const targetTurn = activeTurnId;
      if (targetTurn) {
        try {
          await rpc.call("turn/steer", {
            threadId,
            expectedTurnId: targetTurn,
            input: [{ type: "text", text: followUpText }],
          }, 15_000).promise;
          return;
        } catch (err) {
          if (closingDown || sink.controller.signal.aborted) {
            throw new Error("RUN_CLOSING");
          }
          const msg = err instanceof Error ? err.message : "";
          if (!/turn|active|expected|completed|idle/i.test(msg)) {
            throw err;
          }
        }
      }
      if (closingDown || sink.controller.signal.aborted) {
        throw new Error("RUN_CLOSING");
      }
      const nextTurnResp = await rpc.call("turn/start", {
        threadId,
        input: [{ type: "text", text: followUpText }],
        ...(sink.model ? { model: sink.model } : {}),
        ...(sink.effort ? { effort: sink.effort } : {}),
        approvalPolicy: "never",
        sandboxPolicy,
      }, 25_000).promise;
      if (nextTurnResp?.turn?.id) {
        activeTurnId = String(nextTurnResp.turn.id);
      }
    });

    await Promise.race([
      turnDonePromise,
      closed.then(() => {}),
    ]);
  } catch (err) {
    if (!sink.controller.signal.aborted) {
      failure = failure || (err instanceof Error ? err.message : "Codex app-server failed");
    }
  } finally {
    closingDown = true;
    sink.onSteerClosing?.();
    rpc.close("Codex turn finished");
    procController.abort();
  }

  const [{ code, error }] = await Promise.all([closed, stdoutDone]);
  sink.controller.signal.removeEventListener("abort", onParentAbort);

  const wallMs = Date.now() - startedAtMs;
  if (wallMs > (sink.assistant.usage?.durationMs ?? 0)) {
    sink.onUsage({ durationMs: wallMs });
  }

  const launchFailed = Boolean(error);
  const finalError = launchFailed
    ? `Could not start codex: ${(error as NodeJS.ErrnoException).code ?? "spawn failed"}`
    : failure || (!turnFinished && !sink.controller.signal.aborted && code !== 0
        ? stderr.trim() || `codex app-server exited with status ${code ?? "unknown"}`
        : undefined);

  return { progressed, error: finalError, launchFailed };
}

export async function attemptAgyAcp(
  launch: LaunchFn,
  sink: LiveEngineSink,
  cwd: string,
  prompt: string,
  handoffPrompt: string,
  session: string | undefined,
): Promise<{ progressed: boolean; error?: string; launchFailed: boolean }> {
  const startedAtMs = Date.now();
  const procController = new AbortController();
  let sessionId = "";
  const onParentAbort = () => {
    if (sessionId) {
      rpc.notify("session/cancel", { sessionId });
    }
    procController.abort();
  };
  sink.controller.signal.addEventListener("abort", onParentAbort, { once: true });

  const { child, closed } = launch(
    "agy",
    ["acp", "--stdio", "--dangerously-skip-permissions"],
    cwd,
    procController.signal,
    false,
    {
      RS_INTERNAL_URL: `http://127.0.0.1:${port}`,
      RS_INTERNAL_TOKEN: internalTokenFor(sink.user.username),
      RS_OWNER: sink.user.username,
      RS_THREAD_ID: sink.threadId,
      RS_ENGINE: "agy",
      RS_MODEL: sink.model,
    },
    true,
  );

  const rpc = new JsonRpcStdio(child);
  let stderr = "";
  let progressed = false;
  let failure: string | undefined;
  let closingDown = false;
  let releasedForSchedule = false;
  let adoptedSchedule = false;
  let adoptedScheduleSummary = "";
  const adoptedScheduleIds = new Set<string>();
  let idleHarvestTimer: NodeJS.Timeout | undefined;

  let activePromptReqId = 0;
  let promptSettled = false;
  let resolvePromptDone!: () => void;
  const promptDonePromise = new Promise<void>(resolve => {
    resolvePromptDone = resolve;
  });

  const finishPromptSignal = () => {
    if (promptSettled) return;
    promptSettled = true;
    resolvePromptDone();
  };

  const clearTimers = () => {
    if (idleHarvestTimer) {
      clearTimeout(idleHarvestTimer);
      idleHarvestTimer = undefined;
    }
  };

  const handleAgyIdleForBackgroundTasks = () => {
    if (releasedForSchedule || sink.disableScheduleAdopt || sink.controller.signal.aborted || !sink.harvestAgySchedule) return;
    clearTimers();
    idleHarvestTimer = setTimeout(() => {
      if (releasedForSchedule || sink.controller.signal.aborted || !sink.harvestAgySchedule) return;
      const convId = sink.pendingSession || sessionId || session;
      if (!convId) {
        if (!adoptedSchedule) return;
        releasedForSchedule = true;
        finishPromptSignal();
        return;
      }
      const harvested = sink.harvestAgySchedule(convId, adoptedSchedule);
      if (!harvested.shouldRelease) return;
      if (harvested.adoptedSummary) adoptedScheduleSummary = harvested.adoptedSummary;
      if (harvested.replyText) {
        const existing = sink.assistant.content.trim();
        if (!existing) {
          sink.onText(harvested.replyText, false);
        } else if (!existing.includes(harvested.replyText.slice(0, 80))) {
          sink.onText(harvested.replyText, true);
        }
      }
      if (harvested.extraUsage) sink.onUsage(harvested.extraUsage);
      releasedForSchedule = true;
      finishPromptSignal();
    }, 350);
    idleHarvestTimer.unref();
  };

  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
    if (!sink.disableScheduleAdopt && /root agent idle;\s*waiting for \d+ background task/i.test(stderr.slice(-300))) {
      handleAgyIdleForBackgroundTasks();
    }
  });

  let lastStreamKind: "text" | "thought" | "tool" | null = null;
  const toolCache = new Map<string, ToolEvent>();

  const recordSession = (id: unknown) => {
    if (typeof id !== "string" || !id || id.startsWith("-") || id.includes("\0") || id === sink.pendingSession) return;
    sink.pendingSession = id;
    sink.onSession(id);
  };

  // Auto-approve permission requests if ACP ever asks (matches --dangerously-skip-permissions)
  rpc.onServerRequest((_id, method, params) => {
    if (method === "session/request_permission") {
      const options = Array.isArray(params.options) ? params.options : [];
      const allow = options.find((o: JsonObject) => /allow/i.test(String(o?.kind || o?.optionId || ""))) || options[0];
      return allow ? { outcome: { outcome: "selected", optionId: allow.optionId } } : { outcome: { outcome: "cancelled" } };
    }
    return {};
  });

  rpc.onNotification((method, params) => {
    if (sink.controller.signal.aborted || method !== "session/update") return;
    const upd = params.update as JsonObject | undefined;
    if (!upd || typeof upd !== "object") return;
    const kind = String(upd.sessionUpdate || "");

    if (kind === "agent_message_chunk") {
      const txt = typeof upd.content?.text === "string" ? upd.content.text : "";
      if (!txt) return;
      progressed = true;
      const needBreak = lastStreamKind === "tool";
      lastStreamKind = "text";
      sink.onText(txt, needBreak);
      return;
    }

    if (kind === "agent_thought_chunk") {
      const txt = typeof upd.content?.text === "string" ? upd.content.text : "";
      if (!txt) return;
      progressed = true;
      const needBreak = lastStreamKind === "tool";
      lastStreamKind = "thought";
      sink.onThinking(txt, needBreak);
      return;
    }

    if (kind === "tool_call" || kind === "tool_call_update") {
      const toolId = String(upd.toolCallId || upd.id || "");
      if (!toolId) return;
      progressed = true;
      const prev = toolCache.get(toolId);
      const name = asText(upd.name) || prev?.title?.split(":")[0] || "Tool";
      const paramsObj =
        (upd.args && typeof upd.args === "object" ? upd.args : undefined) ||
        (upd.rawInput && typeof upd.rawInput === "object" ? upd.rawInput : undefined);

      let isAdoptedScheduleStep = adoptedScheduleIds.has(toolId);
      if (name === "schedule" && !sink.disableScheduleAdopt && !isAdoptedScheduleStep && paramsObj) {
        try {
          const adopted = adoptAgySchedule(
            sink.user.username,
            sink.threadId,
            {
              DurationSeconds: typeof paramsObj.DurationSeconds === "number" ? paramsObj.DurationSeconds : undefined,
              CronExpression: typeof paramsObj.CronExpression === "string" ? paramsObj.CronExpression : undefined,
              Prompt: typeof paramsObj.Prompt === "string" ? paramsObj.Prompt : undefined,
            },
            "agy",
            sink.model
          );
          if (adopted) {
            adoptedScheduleIds.add(toolId);
            adoptedSchedule = true;
            isAdoptedScheduleStep = true;
            adoptedScheduleSummary = adopted.oneShot
              ? `${adopted.intervalSeconds ?? adopted.intervalMinutes * 60}秒后单次提醒`
              : `每 ${adopted.intervalMinutes} 分钟定时巡检`;
          }
        } catch {
          // ignore adoption error
        }
      }

      if (!isAdoptedScheduleStep) {
        lastStreamKind = "tool";
      }

      let toolKind: ToolEvent["kind"] = prev?.kind || "tool";
      let detail = "";
      if (isAdoptedScheduleStep) {
        detail = `已交由后台接管 (${adoptedScheduleSummary || "定时巡检"})`;
      } else if (name === "run_command" || name === "execute_command" || upd.kind === "execute") {
        toolKind = "command";
        const cmd = asText(paramsObj?.CommandLine ?? paramsObj?.command) || asText(upd.title);
        if (cmd) detail = cmd.replace(/\s+/g, " ").trim().slice(0, 90);
      } else if (/file|dir|edit|replace|write|read|view|grep|find|sed/i.test(name)) {
        toolKind = "file";
        const fp = asText(paramsObj?.Path ?? paramsObj?.TargetFile ?? paramsObj?.AbsolutePath ?? paramsObj?.DirectoryPath ?? paramsObj?.path);
        if (fp) detail = fp.split("/").slice(-2).join("/");
      } else if (typeof upd.title === "string" && upd.title && upd.title !== name) {
        detail = upd.title.slice(0, 90);
      }

      const rawStatus = String(upd.status || "");
      const status: ToolEvent["status"] = isAdoptedScheduleStep
        ? "done"
        : rawStatus === "completed"
          ? "done"
          : rawStatus === "failed" || rawStatus === "error" || rawStatus === "cancelled"
            ? "error"
            : prev?.status === "done" && !rawStatus
              ? "done"
              : "running";

      const title = detail ? `${name}: ${detail}` : prev?.title || name;
      const inputText = paramsObj
        ? (toolKind === "command" && typeof paramsObj.CommandLine === "string"
            ? paramsObj.CommandLine
            : JSON.stringify(paramsObj, null, 2))
        : prev?.input;

      let outputText = prev?.output;
      if (isAdoptedScheduleStep) {
        outputText = `已自动交由 Research Studio 后台持久化巡检接管（${adoptedScheduleSummary || "定时巡检"}），本轮回复完成后不会阻塞，到点将在当前对话自动汇报。`;
      } else if (upd.rawOutput !== undefined) {
        outputText =
          typeof upd.rawOutput === "string"
            ? upd.rawOutput
            : typeof upd.rawOutput?.output === "string"
              ? upd.rawOutput.output
              : asText(upd.rawOutput);
      } else if (Array.isArray(upd.content) && upd.content.length) {
        const parts = upd.content
          .map((c: JsonObject) => (typeof c?.content?.text === "string" ? c.content.text : asText(c?.text)))
          .filter(Boolean);
        if (parts.length) outputText = parts.join("\n");
      }

      const toolEv: ToolEvent = { id: toolId, title, kind: toolKind, status, input: inputText, output: outputText };
      toolCache.set(toolId, toolEv);
      sink.onTool(toolEv);
      return;
    }

    if (kind === "usage_update") {
      const tu = upd._meta?.antigravity?.turnUsage;
      if (tu && typeof tu === "object") {
        sink.onUsage({
          inputTokens: typeof tu.inputTokens === "number" ? tu.inputTokens : undefined,
          outputTokens: typeof tu.outputTokens === "number" ? tu.outputTokens : undefined,
        });
      }
    }
  });

  const dispatchPrompt = (text: string): number => {
    lastStreamKind = null;
    const { id, promise } = rpc.call(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text }] },
      0, // no RPC timeout: turns can run for hours
    );
    activePromptReqId = id;
    promise.then(
      (res: JsonObject) => {
        if (res?.usage && typeof res.usage === "object") {
          sink.onUsage({
            inputTokens: typeof res.usage.inputTokens === "number" ? res.usage.inputTokens : undefined,
            outputTokens: typeof res.usage.outputTokens === "number" ? res.usage.outputTokens : undefined,
          });
        }
        // Only conclude the run when the LATEST prompt request finishes
        // (an earlier prompt resolves immediately with end_turn when steered by a newer session/prompt!)
        if (id === activePromptReqId) {
          finishPromptSignal();
        }
      },
      (err: Error) => {
        if (id === activePromptReqId) {
          if (!sink.controller.signal.aborted && !releasedForSchedule) {
            failure = failure || err.message || "Antigravity ACP prompt failed";
          }
          finishPromptSignal();
        }
      },
    );
    return id;
  };

  const stdoutDone = rpc.consumeStdout().catch(() => {});

  try {
    await rpc.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "research-studio", version: "1.0.0" },
    }, 20_000).promise;

    let effectivePrompt = prompt;
    if (session) {
      try {
        const res = await rpc.call("session/resume", { sessionId: session, cwd, mcpServers: [] }, 25_000).promise;
        sessionId = String(res?.sessionId || session);
      } catch {
        // Stale or non-resumable session: start fresh with handoffPrompt
        const res = await rpc.call("session/new", { cwd, mcpServers: [] }, 25_000).promise;
        sessionId = String(res?.sessionId || "");
        effectivePrompt = handoffPrompt;
      }
    } else {
      const res = await rpc.call("session/new", { cwd, mcpServers: [] }, 25_000).promise;
      sessionId = String(res?.sessionId || "");
    }
    if (!sessionId) throw new Error("Antigravity ACP did not return sessionId");
    recordSession(sessionId);

    // Configure mode and model before first prompt
    await rpc.call("session/set_mode", { sessionId, modeId: sink.mode }, 10_000).promise.catch(() => {});
    if (sink.model) {
      await rpc.call("session/set_model", { sessionId, modelId: sink.model }, 10_000).promise.catch(() => {});
    }

    dispatchPrompt(effectivePrompt);

    // Register native mid-turn steer handler via AGY ACP concurrent `session/prompt`
    sink.onSteerReady?.(async (followUpText: string) => {
      if (closingDown || promptSettled || sink.controller.signal.aborted) {
        throw new Error("RUN_CLOSING");
      }
      dispatchPrompt(followUpText);
    });

    await Promise.race([
      promptDonePromise,
      closed.then(() => {}),
    ]);
  } catch (err) {
    if (!sink.controller.signal.aborted && !releasedForSchedule) {
      failure = failure || (err instanceof Error ? err.message : "Antigravity ACP failed");
    }
  } finally {
    closingDown = true;
    clearTimers();
    sink.onSteerClosing?.();
    rpc.close("AGY ACP turn finished");
    procController.abort();
  }

  const [{ code, error }] = await Promise.all([closed, stdoutDone]);
  sink.controller.signal.removeEventListener("abort", onParentAbort);

  const wallMs = Date.now() - startedAtMs;
  sink.onUsage({ durationMs: wallMs });

  if (releasedForSchedule) {
    if (sink.assistant.tools) {
      for (const t of sink.assistant.tools) {
        if (t.title.startsWith("schedule") && t.status === "running") {
          t.status = "done";
          sink.onTool(t);
        }
      }
    }
    if (!sink.assistant.content.trim()) {
      const note = `已接管后台定时巡检（${adoptedScheduleSummary || "定时任务"}），到点将自动在当前对话汇报并推送通知。`;
      sink.onText(note, false);
    }
    return { progressed: true, error: undefined, launchFailed: false };
  }

  const launchFailed = Boolean(error);
  const finalError = launchFailed
    ? `Could not start agy: ${(error as NodeJS.ErrnoException).code ?? "spawn failed"}`
    : failure || (!promptSettled && !sink.controller.signal.aborted && code !== 0
        ? stderr.trim() || `agy acp exited with status ${code ?? "unknown"}`
        : undefined);

  return { progressed, error: finalError, launchFailed };
}
