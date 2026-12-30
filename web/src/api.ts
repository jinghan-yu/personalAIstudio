import type {
  ActiveRunInfo,
  AssistantConfig,
  AssistantItem,
  AssistantSnapshot,
  AssistantState,
  Attachment,
  EngineId,
  EnginesMetaResponse,
  FileContentResponse,
  FileEntry,
  GitStatusResponse,
  HealthInfo,
  Message,
  ProjectInfo,
  RunMode,
  ScheduleKind,
  ScheduleRunRecord,
  ScheduleTask,
  StreamEvent,
  TerminalExecResult,
  Thread,
  ThreadSummary,
  UserInfo,
  UserPrefs,
  WorktreeInfo,
} from "./types";

const TOKEN_KEY = "rs_auth_token";

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function withAuthUrl(url: string): string {
  const token = getStoredToken();
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  const token = getStoredToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  if (res.status === 401) {
    setStoredToken(null);
    throw new Error("UNAUTHORIZED");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  health: () => request<HealthInfo>("/api/health"),

  login: async (username: string, password: string) => {
    const res = await request<{ token: string; user: UserInfo }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    setStoredToken(res.token);
    return res;
  },

  logout: async () => {
    try {
      await request<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
    } finally {
      setStoredToken(null);
    }
  },

  me: () => request<{ user: UserInfo }>("/api/auth/me"),

  listProjects: () => request<{ projects: ProjectInfo[] }>("/api/projects"),

  createProject: (name: string, root?: string) =>
    request<{ project: ProjectInfo }>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name, root }),
    }),

  renameProject: (payload: {
    projectPath: string;
    name: string;
    renameFolder?: boolean;
    folderName?: string;
  }) =>
    request<{
      project: ProjectInfo;
      oldPath: string;
      newPath: string;
      renamedFolder: boolean;
      migratedThreadIds?: string[];
    }>("/api/projects/rename", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  restoreProject: (projectPath: string) =>
    request<{ ok: boolean; project: ProjectInfo }>("/api/projects/restore", {
      method: "POST",
      body: JSON.stringify({ projectPath }),
    }),

  deleteProject: (payload: {
    projectPath: string;
    deleteFolder: boolean;
    confirmName?: string;
  }) =>
    request<{
      ok: boolean;
      projectPath: string;
      deleteFolder: boolean;
      deletedThreadIds: string[];
    }>("/api/projects", {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),

  listThreads: (projectPath?: string) => {
    const q = projectPath ? `?projectPath=${encodeURIComponent(projectPath)}` : "";
    return request<{ threads: ThreadSummary[] }>(`/api/threads${q}`);
  },

  createThread: (projectPath: string, engine: EngineId, title?: string) =>
    request<{ thread: Thread }>("/api/threads", {
      method: "POST",
      body: JSON.stringify({ projectPath, engine, title }),
    }),

  getThread: (id: string) =>
    request<{
      thread: Thread;
      activeRun?: { runId: string; status: string; engine: EngineId; supportsMidRun?: boolean };
    }>(`/api/threads/${encodeURIComponent(id)}`),

  updateThread: (
    id: string,
    patch: { title?: string; engine?: EngineId; pinned?: boolean; model?: string; effort?: string }
  ) =>
    request<{ thread: Thread; ok?: boolean; id?: string; title?: string; updatedAt?: string }>(
      `/api/threads/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      }
    ),

  deleteThread: (id: string) =>
    request<{ ok: boolean }>(`/api/threads/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  uploadFile: (projectPath: string, filename: string, mimeType: string, dataBase64: string) =>
    request<{ attachment: Attachment }>("/api/uploads", {
      method: "POST",
      body: JSON.stringify({ projectPath, filename, mimeType, dataBase64 }),
    }),

  sendMessage: (
    threadId: string,
    payload: {
      content: string;
      engine: EngineId;
      attachments?: Attachment[];
      mode?: RunMode;
      model?: string;
      effort?: string;
    }
  ) =>
    request<{
      runId: string;
      userMessage: Message;
      assistantMessage: Message;
      steered?: boolean;
      splitFromMessageId?: string;
      queued: boolean;
    }>(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  stopRun: (runId: string) =>
    request<{ ok: boolean }>(`/api/runs/${encodeURIComponent(runId)}/stop`, {
      method: "POST",
    }),

  activeRuns: () => request<{ runs: ActiveRunInfo[] }>("/api/runs/active"),

  fileTree: (projectPath: string, dir?: string) => {
    const params = new URLSearchParams({ projectPath });
    if (dir) params.set("dir", dir);
    return request<{ cwd: string; entries: FileEntry[] }>(`/api/files/tree?${params.toString()}`);
  },

  fileContent: (absPath: string) =>
    request<FileContentResponse>(`/api/files/content?path=${encodeURIComponent(absPath)}`),

  uploadFileStream: (
    projectPath: string,
    dir: string | undefined,
    file: File,
    onProgress?: (info: { loaded: number; total: number; percent: number; speedBps: number }) => void
  ): {
    promise: Promise<{ file: { name: string; path: string; relativePath: string; size: number; url: string } }>;
    abort: () => void;
  } => {
    const params = new URLSearchParams({ projectPath, filename: file.name || "upload.bin" });
    if (dir && dir !== projectPath) params.set("dir", dir);
    const url = `/api/files/upload-stream?${params.toString()}`;
    const xhr = new XMLHttpRequest();
    const startedAt = Date.now();

    const promise = new Promise<{
      file: { name: string; path: string; relativePath: string; size: number; url: string };
    }>((resolve, reject) => {
      xhr.open("POST", url, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      const token = getStoredToken();
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

      xhr.upload.onprogress = (ev) => {
        const total = ev.lengthComputable && ev.total > 0 ? ev.total : file.size || 1;
        const loaded = Math.min(ev.loaded, total);
        const elapsedSec = Math.max((Date.now() - startedAt) / 1000, 0.2);
        onProgress?.({
          loaded,
          total,
          percent: Math.min(100, Math.round((loaded / total) * 100)),
          speedBps: loaded / elapsedSec,
        });
      };

      xhr.onload = () => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText || "{}");
        } catch {
          // ignore
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed);
        } else {
          reject(new Error(parsed?.error || `上传失败 (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error("网络中断，上传失败"));
      xhr.onabort = () => reject(new Error("已取消上传"));
      xhr.send(file);
    });

    return { promise, abort: () => xhr.abort() };
  },

  gitStatus: (projectPath: string) =>
    request<GitStatusResponse>(`/api/git/status?projectPath=${encodeURIComponent(projectPath)}`),

  gitDiff: (projectPath: string, file?: string) => {
    const params = new URLSearchParams({ projectPath });
    if (file) params.set("file", file);
    return request<{ diff: string }>(`/api/git/diff?${params.toString()}`);
  },

  listWorktrees: (projectPath: string) =>
    request<{ isGit: boolean; worktrees: WorktreeInfo[] }>(
      `/api/git/worktrees?projectPath=${encodeURIComponent(projectPath)}`
    ),

  createWorktree: (projectPath: string, branchName: string) =>
    request<{ worktree: { path: string; name: string; branch: string } }>("/api/git/worktrees", {
      method: "POST",
      body: JSON.stringify({ projectPath, branchName }),
    }),

  deleteWorktree: (projectPath: string, worktreePath: string) =>
    request<{ ok: boolean }>("/api/git/worktrees", {
      method: "DELETE",
      body: JSON.stringify({ projectPath, worktreePath }),
    }),

  terminalExec: (projectPath: string, command: string) =>
    request<TerminalExecResult>("/api/terminal/exec", {
      method: "POST",
      body: JSON.stringify({ projectPath, command }),
    }),

  getPrefs: () => request<{ prefs: UserPrefs }>("/api/prefs"),

  updatePrefs: (prefs: UserPrefs) =>
    request<{ prefs: UserPrefs }>("/api/prefs", {
      method: "PUT",
      body: JSON.stringify(prefs),
    }),

  testPush: () => request<{ ok: boolean }>("/api/prefs/test-push", { method: "POST" }),

  pushStatus: () =>
    request<{
      publicKey: string;
      count: number;
      devices: Array<{
        id: string;
        deviceLabel: string;
        endpoint: string;
        createdAt: string;
        lastUsedAt?: string;
      }>;
    }>("/api/push/status"),

  pushSubscribe: (subscription: PushSubscriptionJSON) =>
    request<{ ok: boolean; count: number }>("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({ subscription }),
    }),

  pushUnsubscribe: (endpoint?: string) =>
    request<{ ok: boolean; count: number }>("/api/push/unsubscribe", {
      method: "POST",
      body: JSON.stringify({ endpoint }),
    }),

  pushTest: () =>
    request<{ ok: boolean; sent: number; failed: number; errors: string[] }>("/api/push/test", {
      method: "POST",
    }),

  enginesMeta: (refresh = false) =>
    request<EnginesMetaResponse>(`/api/engines/meta${refresh ? "?refresh=1" : ""}`),

  listSchedules: () => request<{ schedules: ScheduleTask[] }>("/api/schedules"),

  createSchedule: (payload: {
    name: string;
    kind: ScheduleKind;
    projectPath: string;
    intervalMinutes: number;
    notifyMode: "on_change" | "always" | "never";
    command?: string;
    engine?: EngineId;
    model?: string;
    prompt?: string;
    threadId?: string;
  }) =>
    request<{ schedule: ScheduleTask }>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateSchedule: (id: string, patch: Partial<ScheduleTask>) =>
    request<{ schedule: ScheduleTask }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteSchedule: (id: string) =>
    request<{ ok: boolean }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  runScheduleNow: (id: string) =>
    request<{ schedule: ScheduleTask; record: ScheduleRunRecord }>(
      `/api/schedules/${encodeURIComponent(id)}/run`,
      { method: "POST" }
    ),

  getAssistant: () => request<AssistantSnapshot>("/api/assistant"),

  openAssistantThread: () =>
    request<{ thread: Thread } & AssistantSnapshot>("/api/assistant/open-thread", {
      method: "POST",
    }),

  updateAssistantConfig: (patch: Partial<AssistantConfig>) =>
    request<{ config: AssistantConfig; state: AssistantState }>("/api/assistant/config", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  createAssistantItem: (payload: {
    title: string;
    notes?: string;
    category?: string;
    priority?: string;
    dueDate?: string;
    dueTime?: string;
    remindBeforeDays?: number;
    recurrence?: string;
  }) =>
    request<{ item: AssistantItem; state: AssistantState }>("/api/assistant/items", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateAssistantItem: (id: string, patch: Record<string, unknown>) =>
    request<{ item: AssistantItem; state: AssistantState }>(
      `/api/assistant/items/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      }
    ),

  deleteAssistantItem: (id: string) =>
    request<{ ok: boolean; state: AssistantState }>(
      `/api/assistant/items/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),

  triggerAssistant: (kind: "morning" | "evening") =>
    request<{ triggered: boolean; threadId: string; runId?: string; reason?: string }>(
      "/api/assistant/trigger",
      {
        method: "POST",
        body: JSON.stringify({ kind }),
      }
    ),
};

export function openRunStream(
  runId: string,
  onEvent: (ev: StreamEvent) => void,
  onStreamError?: () => void
): () => void {
  const url = withAuthUrl(`/api/runs/${encodeURIComponent(runId)}/stream`);
  const es = new EventSource(url, { withCredentials: true });
  let closed = false;

  es.onmessage = (evt) => {
    if (closed) return;
    try {
      const parsed = JSON.parse(evt.data) as StreamEvent;
      onEvent(parsed);
      if (parsed.type === "done" || parsed.type === "error") {
        closed = true;
        es.close();
      }
    } catch {
      // ignore malformed chunk
    }
  };

  es.onerror = () => {
    if (closed) return;
    closed = true;
    es.close();
    onStreamError?.();
  };

  return () => {
    closed = true;
    es.close();
  };
}
