import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { gzip } from "node:zlib";
import cors from "cors";
import express, { ErrorRequestHandler } from "express";
import { authenticate, login, logout } from "./auth";
import { corsOrigin, frontendDir, loadTerminalShortcuts, port, verifyInternalToken } from "./config";
import {
  attachmentsFor, buildProjectInfo, content, createProjectDir, findDirectChildProjectRoot,
  gitDiff, gitStatus, isGitRepoFast, listProjectsForUser, projectDirectory, raw, removeProjectDir,
  renameProjectDir, tree, upload, uploadStream, workspacePath,
} from "./files";
import {
  cleanupDeletedProjectPrefsAllUsers, createWorktreeHandler, deleteWorktreeHandler,
  getPrefsHandler, getUserPrefs, hideUserProject, listWorktreesHandler,
  migrateProjectPrefsAllUsers, setUserProjectAlias, terminalExecHandler, testPushHandler,
  unhideUserProject, updatePrefsHandler,
} from "./extras";
import { getEnginesMetaHandler } from "./models_quota";
import {
  createAssistantItemHandler, deleteAssistantItemHandler, getAssistantHandler,
  internalAssistantAction, openAssistantThreadHandler, startAssistantLoop, stopAssistantLoop,
  triggerAssistantHandler, updateAssistantConfigHandler, updateAssistantItemHandler,
} from "./assistant";
import {
  createScheduleHandler, deleteScheduleHandler, deleteSchedulesForProject, internalCreatePatrol,
  internalListPatrols, internalStopPatrol, listSchedulesHandler, migrateSchedulesProjectPath,
  runScheduleNowHandler, startSchedulerLoop, stopSchedulerLoop, updateScheduleHandler,
} from "./scheduler";
import {
  abortAll, abortThread, executableExists, getActive, listRuns, listRunsInPath, startRun,
  steerActiveRun, stopRun, streamRun, withLiveRun,
} from "./runners";
import {
  getPushStatusHandler, subscribePushHandler, testWebPushHandler, unsubscribePushHandler,
} from "./webpush";
import {
  deleteThread, deleteThreadsByProject, listThreads, migrateThreadsProjectPath,
  ownedThread, saveThread, summarize,
} from "./store";
import { engines, HttpError, isEngine, Thread } from "./types";

const app = express();
const api = express.Router();
app.disable("x-powered-by");
if (corsOrigin) app.use(cors({ origin: corsOrigin, credentials: true }));
api.use(express.json({ limit: "25mb" }));
api.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
// Non-blocking gzip for JSON API payloads >= 1 KB (SSE streams and binary downloads bypass res.json)
api.use((req, res, next) => {
  if (req.method === "HEAD" || !/\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""))) {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.headersSent) return origJson(body);
    const json = JSON.stringify(body);
    if (json === undefined) return origJson(body);
    const rawBuf = Buffer.from(json, "utf8");
    if (rawBuf.length < 1024) {
      res.set("Content-Type", "application/json; charset=utf-8");
      res.set("Content-Length", String(rawBuf.length));
      res.end(rawBuf);
      return res;
    }
    gzip(rawBuf, { level: 6 }, (err, gz) => {
      if (res.headersSent || res.destroyed) return;
      res.set("Content-Type", "application/json; charset=utf-8");
      if (err || gz.length >= rawBuf.length) {
        res.set("Content-Length", String(rawBuf.length));
        res.end(rawBuf);
        return;
      }
      res.set("Content-Encoding", "gzip");
      res.vary("Accept-Encoding");
      res.set("Content-Length", String(gz.length));
      res.end(gz);
    });
    return res;
  }) as typeof res.json;
  next();
});

api.get("/health", (_req, res) => {
  res.json({
    ok: true, hostname: hostname(), uptimeSec: Math.floor(process.uptime()),
    engines: Object.fromEntries(engines.map(engine => [engine, executableExists(engine)])),
    shortcuts: loadTerminalShortcuts(),
  });
});

api.post("/auth/login", login);
api.post("/auth/logout", logout);

// Loopback-only internal endpoint for rs-patrol CLI invoked by AGY / Codex / Claude inside a conversation
api.post("/internal/patrol", (req, res) => {
  const ip = req.socket.remoteAddress || "";
  const isLoopback = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  const { action, owner, threadId, name, intervalMinutes, prompt, engine, model, id } = req.body ?? {};
  if (!isLoopback || typeof owner !== "string" || !verifyInternalToken(owner, req.get("X-RS-Internal-Token") || "")) {
    throw new HttpError(403, "Forbidden");
  }
  if (action === "list") {
    res.json({ schedules: internalListPatrols(owner, typeof threadId === "string" ? threadId : undefined) });
    return;
  }
  if (action === "stop") {
    const ok = internalStopPatrol(owner, String(id || threadId || ""));
    res.json({ ok });
    return;
  }
  if (action === "add") {
    if (typeof threadId !== "string" || !threadId) throw new HttpError(400, "Missing threadId");
    if (typeof prompt !== "string" || !prompt.trim()) throw new HttpError(400, "Missing prompt");
    const safeEngine = isEngine(engine) ? engine : undefined;
    const schedule = internalCreatePatrol(
      owner,
      threadId,
      typeof name === "string" ? name.trim() : "",
      Number(intervalMinutes) || 30,
      prompt.trim(),
      safeEngine,
      typeof model === "string" ? model.trim() || undefined : undefined
    );
    res.json({ schedule });
    return;
  }
  throw new HttpError(400, "Unknown action");
});

// Loopback-only internal endpoint for rs-assistant CLI invoked by AGY / Codex / Claude
api.post("/internal/assistant", (req, res) => {
  const ip = req.socket.remoteAddress || "";
  const isLoopback = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  const { owner } = req.body ?? {};
  if (!isLoopback || typeof owner !== "string" || !verifyInternalToken(owner, req.get("X-RS-Internal-Token") || "")) {
    throw new HttpError(403, "Forbidden");
  }
  res.json(internalAssistantAction(owner, (req.body ?? {}) as Record<string, unknown>));
});

api.use(authenticate);
api.get("/auth/me", (req, res) => res.json({ user: req.user }));

api.get("/projects", (req, res) => {
  const prefs = getUserPrefs(req.user.username);
  res.json({ projects: listProjectsForUser(req.user, prefs) });
});

api.post("/projects", (req, res) => {
  const { project, root, isGit } = createProjectDir(req.user, req.body?.name, req.body?.root);
  unhideUserProject(req.user.username, project, true);
  const prefs = getUserPrefs(req.user.username);
  res.json({ project: buildProjectInfo(project, root, false, isGit, prefs) });
});

function workspaceDisplayNameFrom(raw: unknown): string {
  if (typeof raw !== "string" || raw.includes("\0") || raw.includes("/") || raw.includes("\\")) {
    throw new HttpError(400, "工作区名称无效（不能包含路径分隔符）");
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 80) {
    throw new HttpError(400, "工作区名称不能为空且不能超过 80 个字符");
  }
  return trimmed;
}

api.patch("/projects/rename", (req, res) => {
  const body = req.body ?? {};
  const displayName = workspaceDisplayNameFrom(body.name);
  const renameFolder = Boolean(body.renameFolder);

  if (!renameFolder) {
    const targetPath = projectDirectory(req.user, body.projectPath);
    const matchingRoot = req.user.roots.find((r) => path.resolve(r) === path.resolve(targetPath));
    const isRoot = Boolean(matchingRoot);
    const root = matchingRoot ?? findDirectChildProjectRoot(req.user, targetPath) ?? req.user.roots[0];
    const folderName = path.basename(targetPath) || targetPath;
    setUserProjectAlias(
      req.user.username,
      targetPath,
      displayName === folderName ? undefined : displayName
    );
    const prefs = getUserPrefs(req.user.username);
    const project = buildProjectInfo(
      targetPath,
      root,
      isRoot,
      isGitRepoFast(targetPath, root),
      prefs
    );
    res.json({ project, oldPath: targetPath, newPath: targetPath, renamedFolder: false });
    return;
  }

  const currentPath = projectDirectory(req.user, body.projectPath);
  const running = listRunsInPath(currentPath);
  if (running.length > 0) {
    throw new HttpError(
      409,
      `该工作区有 ${running.length} 个正在运行的 AI 任务（如「${running[0].threadTitle}」），请先停止后再重命名磁盘文件夹`
    );
  }

  const folderNameInput =
    typeof body.folderName === "string" && body.folderName.trim() ? body.folderName : displayName;
  const { oldPath, newPath, root, isGit, renamed } = renameProjectDir(
    req.user,
    currentPath,
    folderNameInput
  );

  let migratedThreadIds: string[] = [];
  if (renamed) {
    migratedThreadIds = migrateThreadsProjectPath(oldPath, newPath);
    migrateSchedulesProjectPath(oldPath, newPath);
    migrateProjectPrefsAllUsers(oldPath, newPath);
  }
  const actualFolderName = path.basename(newPath) || newPath;
  setUserProjectAlias(
    req.user.username,
    newPath,
    displayName === actualFolderName ? undefined : displayName
  );
  unhideUserProject(req.user.username, newPath, false);
  const prefs = getUserPrefs(req.user.username);
  const project = buildProjectInfo(newPath, root, false, isGit, prefs);
  res.json({
    project,
    oldPath,
    newPath,
    renamedFolder: renamed,
    migratedThreadIds,
  });
});

api.post("/projects/restore", (req, res) => {
  const targetPath = projectDirectory(req.user, req.body?.projectPath);
  const root = findDirectChildProjectRoot(req.user, targetPath);
  if (!root) throw new HttpError(400, "无效的工作区路径");
  unhideUserProject(req.user.username, targetPath, true);
  const prefs = getUserPrefs(req.user.username);
  res.json({
    ok: true,
    project: buildProjectInfo(targetPath, root, false, isGitRepoFast(targetPath, root), prefs),
  });
});

api.delete("/projects", async (req, res) => {
  const body = req.body ?? {};
  const deleteFolder = Boolean(body.deleteFolder);
  const targetPath = workspacePath(req.user, body.projectPath, "projectPath");
  const root = findDirectChildProjectRoot(req.user, targetPath);
  if (!root) {
    throw new HttpError(400, "不能删除根目录或非直接子目录工作区");
  }

  const running = deleteFolder
    ? listRunsInPath(targetPath)
    : listRunsInPath(targetPath, req.user.username);
  if (running.length > 0) {
    throw new HttpError(
      409,
      `该工作区有 ${running.length} 个正在运行的 AI 任务（如「${running[0].threadTitle}」），请先停止后再删除`
    );
  }

  if (deleteFolder) {
    await removeProjectDir(req.user, targetPath, body.confirmName);
  }

  const ownerScope = deleteFolder ? undefined : req.user.username;
  const removedThreads = deleteThreadsByProject(targetPath, ownerScope);
  const deletedThreadIds = removedThreads.map((t) => t.id);
  const deletedThreadIdSet = new Set(deletedThreadIds);

  for (const t of removedThreads) {
    abortThread(t.id, true);
  }

  deleteSchedulesForProject(targetPath, ownerScope, deletedThreadIdSet);

  if (deleteFolder) {
    cleanupDeletedProjectPrefsAllUsers(targetPath);
  } else {
    hideUserProject(req.user.username, targetPath);
  }

  res.json({
    ok: true,
    projectPath: targetPath,
    deleteFolder,
    deletedThreadIds,
  });
});

api.get("/threads", (req, res) => {
  const project = req.query.projectPath === undefined ? undefined :
    workspacePath(req.user, req.query.projectPath, "projectPath");
  res.json({
    threads: listThreads(req.user.username, project).map(thread => summarize(thread, getActive(thread.id)?.runId)),
  });
});

function titleFrom(title: unknown) {
  if (typeof title !== "string" || title.includes("\0") || !title.trim()) {
    throw new HttpError(400, "Invalid title");
  }
  return title.trim().slice(0, 160);
}

api.post("/threads", (req, res) => {
  const projectPath = projectDirectory(req.user, req.body?.projectPath);
  const { title = "New Conversation", engine = "claude" } = req.body ?? {};
  if (!isEngine(engine)) throw new HttpError(400, "Invalid engine");
  const now = new Date().toISOString();
  const thread: Thread = {
    id: randomUUID(), owner: req.user.username, title: titleFrom(title), projectPath, engine,
    engineSessions: {}, messages: [], createdAt: now, updatedAt: now,
  };
  saveThread(thread);
  res.json({ thread });
});

api.get("/threads/:id", (req, res) => {
  const thread = withLiveRun(ownedThread(req.user.username, req.params.id));
  res.json({ thread, activeRun: getActive(thread.id) });
});

function optionalToken(val: unknown, label: string): string | undefined {
  if (val === undefined || val === null || val === "") return undefined;
  if (typeof val !== "string" || val.length > 80 || val.startsWith("-") || !/^[a-zA-Z0-9._:\[\]-]+$/.test(val)) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return val;
}

api.get("/engines/meta", getEnginesMetaHandler);

api.patch("/threads/:id", (req, res) => {
  const thread = ownedThread(req.user.username, req.params.id);
  const { title, engine, pinned, model, effort } = req.body ?? {};
  if (title !== undefined) thread.title = titleFrom(title);
  if (engine !== undefined) {
    if (!isEngine(engine)) throw new HttpError(400, "Invalid engine");
    thread.engine = engine;
  }
  if (model !== undefined) thread.model = optionalToken(model, "model");
  if (effort !== undefined) thread.effort = optionalToken(effort, "effort");
  if (pinned !== undefined) {
    if (typeof pinned !== "boolean") throw new HttpError(400, "Invalid pinned value");
    thread.pinned = pinned;
  }
  thread.updatedAt = new Date().toISOString();
  saveThread(thread);
  res.json({
    thread,
    ok: true,
    id: thread.id,
    title: thread.title,
    updatedAt: thread.updatedAt,
  });
});

api.delete("/threads/:id", (req, res) => {
  const thread = ownedThread(req.user.username, req.params.id);
  deleteThread(thread.id);
  abortThread(thread.id, true);
  res.json({ ok: true });
});

api.post("/threads/:id/messages", async (req, res) => {
  const thread = ownedThread(req.user.username, req.params.id);
  const project = projectDirectory(req.user, thread.projectPath);
  const { content, engine, attachments, mode = "auto", model, effort } = req.body ?? {};
  if (!isEngine(engine)) throw new HttpError(400, "Invalid engine");
  if (mode !== "plan" && mode !== "auto") throw new HttpError(400, "Invalid mode");
  if (typeof content !== "string" || content.includes("\0")) throw new HttpError(400, "Invalid content");
  const files = attachmentsFor(req.user, project, attachments);
  if (!content.trim() && !files?.length) throw new HttpError(400, "A message or attachment is required");
  const safeModel = optionalToken(model, "model");
  const safeEffort = optionalToken(effort, "effort");

  // If this thread already has an active CLI run, natively steer / inject mid-run!
  if (getActive(thread.id)) {
    const steered = await steerActiveRun(req.user, thread, content, files);
    if (steered) {
      res.json(steered);
      return;
    }
    // Active run was in the final milliseconds of tearing down; wait briefly and start a fresh turn seamlessly.
    for (let i = 0; i < 12 && getActive(thread.id); i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    if (getActive(thread.id)) {
      throw new HttpError(409, "当前运行实例的输入通道已关闭，暂无法途中插话，请等待本轮结束或手动停止后重试");
    }
    const freshThread = ownedThread(req.user.username, req.params.id);
    res.json(startRun(req.user, freshThread, engine, content, mode, files, safeModel, safeEffort));
    return;
  }

  res.json(startRun(req.user, thread, engine, content, mode, files, safeModel, safeEffort));
});

api.get("/runs/active", (req, res) => res.json({ runs: listRuns(req.user.username) }));
api.get("/runs/:runId/stream", (req, res) => streamRun(req.user.username, req.params.runId, res));
api.post("/runs/:runId/stop", (req, res) => {
  stopRun(req.user.username, req.params.runId);
  res.json({ ok: true });
});

api.post("/uploads", upload);
api.post("/files/upload-stream", uploadStream);
api.get("/files/tree", tree);
api.get("/files/content", content);
api.get("/files/raw", raw);
api.get("/git/status", gitStatus);
api.get("/git/diff", gitDiff);
api.get("/git/worktrees", listWorktreesHandler);
api.post("/git/worktrees", createWorktreeHandler);
api.delete("/git/worktrees", deleteWorktreeHandler);
api.post("/terminal/exec", terminalExecHandler);
api.get("/prefs", getPrefsHandler);
api.put("/prefs", updatePrefsHandler);
api.post("/prefs/test-push", testPushHandler);
api.get("/push/status", getPushStatusHandler);
api.post("/push/subscribe", subscribePushHandler);
api.post("/push/unsubscribe", unsubscribePushHandler);
api.post("/push/test", testWebPushHandler);
api.get("/schedules", listSchedulesHandler);
api.post("/schedules", createScheduleHandler);
api.patch("/schedules/:id", updateScheduleHandler);
api.delete("/schedules/:id", deleteScheduleHandler);
api.post("/schedules/:id/run", runScheduleNowHandler);
api.get("/assistant", getAssistantHandler);
api.post("/assistant/open-thread", openAssistantThreadHandler);
api.put("/assistant/config", updateAssistantConfigHandler);
api.post("/assistant/items", createAssistantItemHandler);
api.patch("/assistant/items/:id", updateAssistantItemHandler);
api.delete("/assistant/items/:id", deleteAssistantItemHandler);
api.post("/assistant/trigger", triggerAssistantHandler);
api.use((_req, res) => res.status(404).json({ error: "Endpoint not found" }));
app.use("/api", api);

if (existsSync(frontendDir)) {
  app.get("/sw.js", (_req, res, next) => {
    const sw = path.join(frontendDir, "sw.js");
    if (existsSync(sw)) {
      res.set("Cache-Control", "no-cache, no-store, must-revalidate");
      res.type("application/javascript").sendFile(sw);
    } else {
      next();
    }
  });
  app.use(
    express.static(frontendDir, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.set("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          res.set("Cache-Control", "no-cache, no-store, must-revalidate");
        }
      },
    })
  );
  // Never serve index.html for missing static assets (prevents MIME-error blank screen in cached PWAs)
  app.get("/assets/{*path}", (_req, res) => {
    res.status(404).type("text/plain").send("Asset not found");
  });
  app.get("/{*path}", (_req, res, next) => {
    const index = path.join(frontendDir, "index.html");
    if (existsSync(index)) {
      res.set("Cache-Control", "no-cache, no-store, must-revalidate");
      res.sendFile(index);
    } else next();
  });
}

const errors: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
  } else if (error?.type === "entity.too.large") {
    res.status(413).json({ error: "Request body too large" });
  } else if (error?.type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON body" });
  } else if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
    res.status(404).json({ error: "File or directory not found" });
  } else if (error?.code === "EEXIST") {
    res.status(409).json({ error: "Path already exists" });
  } else {
    console.error("Unhandled request error", error);
    res.status(500).json({ error: "Internal server error" });
  }
};
app.use(errors);

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`Research Studio listening on port ${port}`);
  startSchedulerLoop();
  startAssistantLoop();
});
// Allow multi-GB streaming uploads and long-lived SSE connections without premature 5-min timeouts.
// Keep-alive timeout (95s) outlives reverse-proxy/tunnel idle pools (60-90s) to avoid connection-reset races.
server.requestTimeout = 0;
server.keepAliveTimeout = 95_000;
server.headersTimeout = 100_000;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopSchedulerLoop();
    stopAssistantLoop();
    abortAll();
    server.close();
  });
}
