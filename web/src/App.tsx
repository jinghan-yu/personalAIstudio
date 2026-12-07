import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, openRunStream } from "./api";
import { ChatCanvas } from "./components/ChatCanvas";
import { ImageLightbox } from "./components/ImageLightbox";
import { InspectorPane, type InspectorTab } from "./components/InspectorPane";
import { LoginScreen } from "./components/LoginScreen";
import { NotifyModal } from "./components/NotifyModal";
import { PdfLightbox } from "./components/PdfLightbox";
import { QuotaModal } from "./components/QuotaModal";
import { Sidebar } from "./components/Sidebar";
import { ThreadPatrolModal } from "./components/ThreadPatrolModal";
import { TopBar } from "./components/TopBar";
import { safeDownloadFile } from "./lib/download";
import type {
  ActiveRunInfo,
  Attachment,
  EngineId,
  EnginesMetaResponse,
  GitStatusResponse,
  HealthInfo,
  Message,
  ProjectInfo,
  RunMode,
  ScheduleTask,
  StreamEvent,
  Thread,
  ThreadSummary,
  ToolEvent,
  UserInfo,
} from "./types";

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("rs_theme");
      return saved ? saved === "dark" : true;
    } catch {
      return true;
    }
  });

  const [booting, setBooting] = useState(true);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);

  // Workspace state
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [selectedProjectPath, setSelectedProjectPath] = useState<string>("");
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeThread, setActiveThread] = useState<Thread | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<EngineId>("codex");
  const [selectedModels, setSelectedModels] = useState<Partial<Record<EngineId, string>>>({});
  const [selectedEfforts, setSelectedEfforts] = useState<Partial<Record<EngineId, string>>>({});
  const [enginesMeta, setEnginesMeta] = useState<EnginesMetaResponse | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [schedules, setSchedules] = useState<ScheduleTask[]>([]);
  const [threadPatrolOpen, setThreadPatrolOpen] = useState(false);
  const [mode, setMode] = useState<RunMode>("auto");

  // Streaming / Active Run state
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);
  const [activeRuns, setActiveRuns] = useState<ActiveRunInfo[]>([]);
  const streamCloseRef = useRef<(() => void) | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  // Attachments
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);

  // Inspector & Responsive drawers
  const [gitStatus, setGitStatus] = useState<GitStatusResponse | null>(null);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : false
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("assistant");
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 1024 : false
  );
  const [mobileSidebarMounted, setMobileSidebarMounted] = useState(false);
  const [mobileInspectorMounted, setMobileInspectorMounted] = useState(false);
  const [fileNavTarget, setFileNavTarget] = useState<{
    path: string;
    isDir: boolean;
    seq: number;
  } | null>(null);
  const activeThreadRef = useRef<Thread | null>(null);
  const currentRunIdRef = useRef<string | null>(null);
  activeThreadRef.current = activeThread;
  currentRunIdRef.current = currentRunId;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsMobileViewport(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  // Lazy-mount mobile drawers on open and unmount after slide-out transition (340ms) to save iOS RAM/GPU
  useEffect(() => {
    if (!isMobileViewport) {
      setMobileSidebarMounted(false);
      return;
    }
    if (mobileSidebarOpen) {
      setMobileSidebarMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setMobileSidebarMounted(false), 340);
    return () => window.clearTimeout(timer);
  }, [isMobileViewport, mobileSidebarOpen]);

  useEffect(() => {
    if (!isMobileViewport) {
      setMobileInspectorMounted(false);
      return;
    }
    if (inspectorOpen) {
      setMobileInspectorMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setMobileInspectorMounted(false), 340);
    return () => window.clearTimeout(timer);
  }, [isMobileViewport, inspectorOpen]);
  const [assistantPendingCount, setAssistantPendingCount] = useState(0);
  const [assistantRefreshTick, setAssistantRefreshTick] = useState(0);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    url: string;
    downloadUrl: string;
    name: string;
  } | null>(null);
  const [lightboxPdf, setLightboxPdf] = useState<{
    url: string;
    downloadUrl: string;
    name: string;
  } | null>(null);
  const [downloadBusyName, setDownloadBusyName] = useState<string | null>(null);
  const [pendingShareFile, setPendingShareFile] = useState<File | null>(null);

  const handlePreviewImage = useCallback((url: string, name: string, downloadUrl: string) => {
    setLightboxPdf(null);
    setLightboxImage({ url, name, downloadUrl });
  }, []);

  const handlePreviewPdf = useCallback((url: string, name: string, downloadUrl: string) => {
    setLightboxImage(null);
    setLightboxPdf({ url, name, downloadUrl });
  }, []);

  const handleDownloadFile = useCallback((downloadUrl: string, name: string) => {
    setPendingShareFile(null);
    void safeDownloadFile(downloadUrl, name, {
      onBusyChange: setDownloadBusyName,
      onNeedTapShare: (file) => setPendingShareFile(file),
    });
  }, []);

  // Apply Dark/Light theme to <html> & iOS status bar color
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add("dark");
    else root.classList.remove("dark");
    try {
      localStorage.setItem("rs_theme", darkMode ? "dark" : "light");
    } catch {
      // ignore
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", darkMode ? "#0d0f13" : "#f8f9fb");
    }
  }, [darkMode]);

  // Initial boot: check health + existing auth session
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const h = await api.health();
        if (alive) setHealth(h);
      } catch {
        // ignore
      }
      try {
        const { user: u } = await api.me();
        if (alive) setUser(u);
      } catch {
        if (alive) setUser(null);
      } finally {
        if (alive) setBooting(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const refreshGit = useCallback(async (projPath: string) => {
    if (!projPath) return;
    try {
      const gs = await api.gitStatus(projPath);
      setGitStatus(gs);
    } catch {
      setGitStatus(null);
    }
  }, []);

  const refreshSchedules = useCallback(async () => {
    try {
      const res = await api.listSchedules();
      setSchedules(res.schedules);
    } catch {
      // ignore
    }
  }, []);

  const refreshActiveRuns = useCallback(async () => {
    try {
      const res = await api.activeRuns();
      setActiveRuns(res.runs);
      return res.runs;
    } catch {
      return [];
    }
  }, []);

  const refreshThreads = useCallback(async () => {
    try {
      const res = await api.listThreads();
      setThreads(res.threads);
      return res.threads;
    } catch {
      return [];
    }
  }, []);

  const refreshEnginesMeta = useCallback(async (force = false) => {
    setQuotaLoading(true);
    try {
      const data = await api.enginesMeta(force);
      setEnginesMeta(data);
      setSelectedModels((prev) => {
        const next = { ...prev };
        for (const eng of ["agy", "codex", "claude"] as EngineId[]) {
          const def = data.engines[eng]?.defaultModel || data.engines[eng]?.models[0]?.id;
          if (!next[eng] && def) next[eng] = def;
        }
        return next;
      });
    } catch {
      // ignore
    } finally {
      setQuotaLoading(false);
    }
  }, []);

  const refreshAssistant = useCallback(async () => {
    try {
      const snap = await api.getAssistant();
      const pending = snap.state.items.filter(
        (i) => i.status === "pending" || i.status === "in_progress"
      ).length;
      setAssistantPendingCount(pending);
      setAssistantRefreshTick((t) => t + 1);
    } catch {
      // ignore
    }
  }, []);

  // Load projects, threads, and engine models/quotas after login
  useEffect(() => {
    if (!user) return;
    let alive = true;
    (async () => {
      try {
        const res = await api.listProjects();
        if (!alive) return;
        setProjects(res.projects);
        const preferred =
          res.projects.find((p) => p.isRoot)?.path ||
          user.roots[0] ||
          res.projects[0]?.path ||
          "";
        setSelectedProjectPath((prev) =>
          prev && res.projects.some((p) => p.path === prev) ? prev : preferred
        );
      } catch {
        // ignore
      }
      refreshThreads();
      refreshActiveRuns();
      refreshSchedules();
      refreshAssistant();
      refreshEnginesMeta(false);
    })();
    return () => {
      alive = false;
    };
  }, [user, refreshThreads, refreshActiveRuns, refreshSchedules, refreshAssistant, refreshEnginesMeta]);

  // Cleanup SSE on unmount
  useEffect(() => {
    return () => {
      streamCloseRef.current?.();
    };
  }, []);

  const attachStream = useCallback(
    (runId: string, assistantMessageId: string, projPath: string) => {
      streamCloseRef.current?.();
      setCurrentRunId(runId);

      // Batch & throttle high-frequency SSE chunks (90ms) so reconnect burst replays (100+ events)
      // collapse into a single React/Markdown render instead of freezing iOS WebKit's main thread.
      const pendingEvents: StreamEvent[] = [];
      let flushTimer: number | null = null;
      let disposed = false;

      const flush = () => {
        flushTimer = null;
        if (disposed || pendingEvents.length === 0) return;
        const batch = pendingEvents.splice(0, pendingEvents.length);
        let terminalEv: StreamEvent | null = null;
        for (const ev of batch) {
          if (ev.type === "done" || ev.type === "error") {
            terminalEv = ev;
          }
        }

        setActiveThread((prev) => {
          if (!prev) return prev;
          const msgs = [...prev.messages];
          let idx = msgs.findIndex((m) => m.id === assistantMessageId);
          if (idx === -1 && msgs.length > 0 && msgs[msgs.length - 1].role === "assistant") {
            idx = msgs.length - 1;
          }
          if (idx === -1) return prev;

          let cur: Message = { ...msgs[idx] };
          let tools: ToolEvent[] | undefined = cur.tools ? [...cur.tools] : undefined;

          for (const ev of batch) {
            if (ev.type === "status") {
              cur.status = ev.status;
              cur.engine = ev.engine;
            } else if (ev.type === "text_delta") {
              cur.content = (cur.content || "") + ev.delta;
              if (cur.status === "queued") cur.status = "running";
            } else if (ev.type === "thinking_delta") {
              cur.thinking = (cur.thinking || "") + ev.delta;
              if (cur.status === "queued") cur.status = "running";
            } else if (ev.type === "tool_event") {
              if (!tools) tools = [];
              const existingIdx = tools.findIndex((t) => t.id === ev.tool.id);
              if (existingIdx >= 0) tools[existingIdx] = ev.tool;
              else tools.push(ev.tool);
            } else if (ev.type === "usage") {
              cur.usage = { ...(cur.usage || {}), ...ev.usage };
            } else if (ev.type === "done") {
              cur = ev.message;
              tools = ev.message.tools;
            } else if (ev.type === "error") {
              cur.status = "error";
              cur.error = ev.error;
            }
          }

          if (tools !== undefined && cur.tools !== tools) {
            cur.tools = tools;
          }
          msgs[idx] = cur;
          return { ...prev, messages: msgs };
        });

        if (terminalEv && (terminalEv.type === "done" || terminalEv.type === "error")) {
          setCurrentRunId(null);
          refreshThreads();
          refreshGit(projPath);
          refreshActiveRuns();
          refreshSchedules();
          refreshAssistant();
          refreshEnginesMeta(true);
          if (
            typeof Notification !== "undefined" &&
            Notification.permission === "granted" &&
            document.hidden
          ) {
            const title = `Research Studio · ${projPath.split("/").pop() || "research"}`;
            const body =
              terminalEv.type === "error"
                ? `执行出错：${terminalEv.error}`
                : (terminalEv.message.content || "任务已完成").slice(0, 120);
            new Notification(title, { body });
          }
        }
      };

      const closeEs = openRunStream(
        runId,
        (ev: StreamEvent) => {
          if (disposed) return;
          pendingEvents.push(ev);
          if (ev.type === "done" || ev.type === "error") {
            if (flushTimer !== null) {
              window.clearTimeout(flushTimer);
              flushTimer = null;
            }
            flush();
          } else if (flushTimer === null) {
            flushTimer = window.setTimeout(flush, 120);
          }
        },
        () => {
          if (disposed) return;
          if (flushTimer !== null) {
            window.clearTimeout(flushTimer);
            flushTimer = null;
          }
          flush();
          setCurrentRunId(null);
          refreshActiveRuns();
        }
      );

      streamCloseRef.current = () => {
        disposed = true;
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        pendingEvents.length = 0;
        closeEs();
      };
    },
    [refreshThreads, refreshGit, refreshActiveRuns, refreshSchedules, refreshAssistant, refreshEnginesMeta]
  );

  // Poll active runs + auto-attach scheduled wakeups without recreating timer per token;
  // pause while tab/PWA is backgrounded and perform one clean sync on foreground resume.
  useEffect(() => {
    if (!user) return;
    let inFlight = false;
    let tickCount = 0;
    let resumeTimer: number | null = null;

    const pollOnce = async (forceSchedules = false) => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      tickCount += 1;
      try {
        const [runs, latestThreads] = await Promise.all([
          refreshActiveRuns(),
          refreshThreads(),
        ]);
        if (forceSchedules || tickCount % 3 === 0) {
          refreshSchedules();
        }

        const openThread = activeThreadRef.current;
        if (!openThread || currentRunIdRef.current) return;

        const runForOpen = runs.find((r) => r.threadId === openThread.id);
        if (runForOpen) {
          try {
            const full = await api.getThread(openThread.id);
            setActiveThread(full.thread);
            const lastAsst = [...full.thread.messages].reverse().find((m) => m.role === "assistant");
            if (lastAsst) {
              attachStream(runForOpen.runId, lastAsst.id, full.thread.projectPath);
            }
          } catch {
            // ignore
          }
          return;
        }

        // If a scheduled turn finished while this thread was open (or suspended in background), pull new reply
        const hasPendingLocal = openThread.messages.some(
          (m) => m.status === "running" || m.status === "queued"
        );
        const summary = latestThreads.find((t) => t.id === openThread.id);
        if (
          hasPendingLocal ||
          (summary &&
            (summary.messageCount > openThread.messages.length ||
              summary.updatedAt !== openThread.updatedAt))
        ) {
          try {
            const full = await api.getThread(openThread.id);
            setActiveThread(full.thread);
          } catch {
            // ignore
          }
        }
      } finally {
        inFlight = false;
      }
    };

    const id = window.setInterval(() => {
      void pollOnce(false);
    }, 5000);

    const onVisibility = () => {
      if (!document.hidden) {
        if (resumeTimer !== null) window.clearTimeout(resumeTimer);
        resumeTimer = window.setTimeout(() => {
          resumeTimer = null;
          void pollOnce(true);
        }, 250);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(id);
      if (resumeTimer !== null) window.clearTimeout(resumeTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user, attachStream, refreshActiveRuns, refreshThreads, refreshSchedules]);

  // When selectedProjectPath changes, refresh git status
  useEffect(() => {
    if (!user || !selectedProjectPath) return;
    refreshGit(selectedProjectPath);
  }, [user, selectedProjectPath, refreshGit]);

  const handleSelectThread = useCallback(
    async (threadId: string) => {
      streamCloseRef.current?.();
      setCurrentRunId(null);
      setMobileSidebarOpen(false);
      try {
        const res = await api.getThread(threadId);
        setActiveThread(res.thread);
        setSelectedProjectPath(res.thread.projectPath);
        setSelectedEngine(res.thread.engine);
        if (res.thread.model) {
          setSelectedModels((prev) => ({ ...prev, [res.thread.engine]: res.thread.model }));
        }
        if (res.thread.effort !== undefined) {
          setSelectedEfforts((prev) => ({ ...prev, [res.thread.engine]: res.thread.effort || "" }));
        }
        if (res.activeRun) {
          const lastAssistant = [...res.thread.messages]
            .reverse()
            .find((m) => m.role === "assistant");
          if (lastAssistant) {
            attachStream(res.activeRun.runId, lastAssistant.id, res.thread.projectPath);
          }
        }
      } catch {
        // ignore
      }
    },
    [attachStream]
  );

  // Open thread from push notification click (URL ?thread=... or Service Worker postMessage)
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const tid = params.get("thread");
    if (tid) {
      void handleSelectThread(tid);
      params.delete("thread");
      const clean = params.toString();
      window.history.replaceState({}, "", clean ? `/?${clean}` : "/");
    }

    if (!("serviceWorker" in navigator)) return;
    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data?.type === "OPEN_THREAD" && typeof ev.data.threadId === "string") {
        void handleSelectThread(ev.data.threadId);
      }
    };
    navigator.serviceWorker.addEventListener("message", onSwMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onSwMessage);
  }, [user, handleSelectThread]);

  const handleNewThread = (projectPath?: string) => {
    streamCloseRef.current?.();
    setCurrentRunId(null);
    if (projectPath) {
      setSelectedProjectPath(projectPath);
    } else {
      const rootPath = projects.find((p) => p.isRoot)?.path || user?.roots?.[0];
      if (rootPath) setSelectedProjectPath(rootPath);
    }
    setActiveThread(null);
    setPendingAttachments([]);
    setMobileSidebarOpen(false);
  };

  const handleOpenAssistantChat = async () => {
    setMobileSidebarOpen(false);
    if (window.innerWidth < 1024) setInspectorOpen(false);
    try {
      const res = await api.openAssistantThread();
      await refreshThreads();
      await handleSelectThread(res.thread.id);
      const pending = res.state.items.filter(
        (i) => i.status === "pending" || i.status === "in_progress"
      ).length;
      setAssistantPendingCount(pending);
    } catch (err) {
      alert(err instanceof Error ? err.message : "无法打开个人助理对话");
    }
  };

  const handleOpenAssistantPanel = () => {
    setMobileSidebarOpen(false);
    setInspectorTab("assistant");
    setInspectorOpen(true);
    refreshAssistant();
  };

  const handleOpenWorkspaceFile = useCallback((absPath: string, isDir: boolean) => {
    setMobileSidebarOpen(false);
    setInspectorTab("files");
    setInspectorOpen(true);
    setFileNavTarget({ path: absPath, isDir, seq: Date.now() });
  }, []);

  const handleSelectProject = (projectPath: string) => {
    streamCloseRef.current?.();
    setCurrentRunId(null);
    setSelectedProjectPath(projectPath);
    setActiveThread(null);
    setPendingAttachments([]);
    setMobileSidebarOpen(false);
  };

  const refreshProjects = useCallback(async () => {
    try {
      const list = await api.listProjects();
      setProjects(list.projects);
    } catch {
      // ignore
    }
  }, []);

  const handleCreateProject = async (name: string) => {
    const res = await api.createProject(name);
    await refreshProjects();
    handleSelectProject(res.project.path);
  };

  const handleCreateWorktree = async (projectPath: string, branchName: string) => {
    const res = await api.createWorktree(projectPath, branchName);
    await refreshProjects();
    handleSelectProject(res.worktree.path);
  };

  const handleSelectEngine = async (engine: EngineId) => {
    setSelectedEngine(engine);
    if (activeThread) {
      const nextModel = selectedModels[engine];
      const nextEffort = selectedEfforts[engine];
      setActiveThread((prev) =>
        prev ? { ...prev, engine, model: nextModel, effort: nextEffort || undefined } : prev
      );
      try {
        await api.updateThread(activeThread.id, {
          engine,
          model: nextModel,
          effort: nextEffort || "",
        });
        refreshThreads();
      } catch {
        // ignore
      }
    }
  };

  const handleSelectModel = async (model: string) => {
    setSelectedModels((prev) => ({ ...prev, [selectedEngine]: model }));
    if (activeThread) {
      setActiveThread((prev) => (prev ? { ...prev, model } : prev));
      try {
        await api.updateThread(activeThread.id, { model });
      } catch {
        // ignore
      }
    }
  };

  const handleSelectEffort = async (effort: string) => {
    setSelectedEfforts((prev) => ({ ...prev, [selectedEngine]: effort }));
    if (activeThread) {
      setActiveThread((prev) => (prev ? { ...prev, effort: effort || undefined } : prev));
      try {
        await api.updateThread(activeThread.id, { effort });
      } catch {
        // ignore
      }
    }
  };

  const handleTogglePin = async (t: ThreadSummary) => {
    await api.updateThread(t.id, { pinned: !t.pinned });
    refreshThreads();
  };

  const handleDeleteThread = async (threadId: string) => {
    await api.deleteThread(threadId);
    if (activeThread?.id === threadId) {
      streamCloseRef.current?.();
      setCurrentRunId(null);
      setActiveThread(null);
    }
    refreshThreads();
    refreshActiveRuns();
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    if (!selectedProjectPath) return;
    setUploading(true);
    try {
      const arr = Array.from(files);
      const uploaded: Attachment[] = [];
      for (const f of arr) {
        const b64 = await fileToBase64(f);
        const res = await api.uploadFile(
          selectedProjectPath,
          f.name || "attachment",
          f.type || "application/octet-stream",
          b64
        );
        uploaded.push(res.attachment);
      }
      setPendingAttachments((prev) => [...prev, ...uploaded]);
    } catch (err) {
      alert(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
    }
  };

  const handleSend = async (text: string) => {
    if (!selectedProjectPath) return;
    try {
      let thread = activeThread;
      if (!thread) {
        const created = await api.createThread(selectedProjectPath, selectedEngine);
        thread = created.thread;
        setActiveThread(thread);
      }

      const attachments = pendingAttachments;
      setPendingAttachments([]);

      const currentModel = selectedModels[selectedEngine];
      const currentEffort = selectedEfforts[selectedEngine];

      const res = await api.sendMessage(thread.id, {
        content: text,
        engine: selectedEngine,
        attachments,
        mode,
        model: currentModel,
        effort: currentEffort || undefined,
      });

      setActiveThread((prev) => {
        const base = prev || thread!;
        const autoTitle =
          base.title === "New Conversation" ? text.slice(0, 36) : base.title;
        return {
          ...base,
          title: autoTitle,
          engine: selectedEngine,
          messages: [...base.messages, res.userMessage, res.assistantMessage],
        };
      });

      attachStream(res.runId, res.assistantMessage.id, selectedProjectPath);
      refreshThreads();
      refreshActiveRuns();
    } catch (err) {
      alert(err instanceof Error ? err.message : "发送失败");
    }
  };

  const activeThreadRunId = useMemo(() => {
    if (currentRunId) return currentRunId;
    if (!activeThread) return null;
    return activeRuns.find((r) => r.threadId === activeThread.id)?.runId || null;
  }, [currentRunId, activeRuns, activeThread]);

  const handleStop = async () => {
    const targetRunId = activeThreadRunId;
    if (!targetRunId) return;
    try {
      await api.stopRun(targetRunId);
      if (targetRunId === currentRunId) {
        streamCloseRef.current?.();
        setCurrentRunId(null);
      }
      refreshActiveRuns();
      if (activeThread) {
        const full = await api.getThread(activeThread.id).catch(() => null);
        if (full) setActiveThread(full.thread);
      }
    } catch {
      // ignore
    }
  };

  const handleStopSpecificRun = async (runId: string) => {
    try {
      await api.stopRun(runId);
      if (runId === currentRunId) {
        streamCloseRef.current?.();
        setCurrentRunId(null);
      }
      refreshActiveRuns();
    } catch {
      // ignore
    }
  };

  const handleLogout = async () => {
    streamCloseRef.current?.();
    await api.logout();
    setUser(null);
    setActiveThread(null);
    setThreads([]);
    setCurrentRunId(null);
  };

  const activeRunThreadIds = useMemo(
    () => new Set(activeRuns.map((r) => r.threadId)),
    [activeRuns]
  );

  const activeThreadPatrol = useMemo(
    () =>
      activeThread
        ? schedules.find((s) => s.threadId === activeThread.id && s.kind === "ai") || null
        : null,
    [schedules, activeThread]
  );

  const selectedProjectName = useMemo(() => {
    const found = projects.find((p) => p.path === selectedProjectPath);
    return found?.name || selectedProjectPath.split("/").pop() || "research";
  }, [projects, selectedProjectPath]);

  if (booting) {
    return (
      <div
        className="h-full w-full flex items-center justify-center text-[13px]"
        style={{ backgroundColor: "var(--bg-canvas)", color: "var(--text-muted)" }}
      >
        正在连接服务器...
      </div>
    );
  }

  if (!user) {
    return <LoginScreen health={health} onLoggedIn={(u) => setUser(u)} />;
  }

  // Touch swipe handlers for native iOS drawer dismissal
  const onDrawerTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const onLeftDrawerTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = Math.abs(t.clientY - start.y);
    if (dx < -65 && dy < 70) setMobileSidebarOpen(false);
  };

  const onRightDrawerTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = Math.abs(t.clientY - start.y);
    if (dx > 75 && dy < 70) setInspectorOpen(false);
  };

  const sidebarNode = (
    <Sidebar
      user={user}
      health={health}
      projects={projects}
      selectedProjectPath={selectedProjectPath}
      threads={threads}
      activeThreadId={activeThread?.id || null}
      activeRunThreadIds={activeRunThreadIds}
      assistantPendingCount={assistantPendingCount}
      darkMode={darkMode}
      onToggleTheme={() => setDarkMode((d) => !d)}
      onSelectProject={handleSelectProject}
      onCreateProject={handleCreateProject}
      onSelectThread={handleSelectThread}
      onNewThread={handleNewThread}
      onOpenAssistantChat={handleOpenAssistantChat}
      onOpenAssistantPanel={handleOpenAssistantPanel}
      onOpenQuota={() => {
        setMobileSidebarOpen(false);
        setQuotaOpen(true);
        refreshEnginesMeta(true);
      }}
      onTogglePin={handleTogglePin}
      onDeleteThread={handleDeleteThread}
      onOpenNotify={() => {
        setMobileSidebarOpen(false);
        setNotifyOpen(true);
      }}
      onLogout={handleLogout}
      onCloseMobile={() => setMobileSidebarOpen(false)}
    />
  );

  return (
    <div
      className="h-full w-full flex overflow-hidden overscroll-none"
      style={{ backgroundColor: "var(--bg-canvas)", color: "var(--text-primary)" }}
    >
      {/* Desktop Left Sidebar */}
      {!isMobileViewport && desktopSidebarOpen && (
        <div className="hidden lg:block w-[248px] xl:w-[272px] shrink-0 h-full overflow-hidden">
          {sidebarNode}
        </div>
      )}

      {/* Mobile Left Sidebar Drawer — mounted only when open/animating to save iOS RAM & GPU */}
      {isMobileViewport && (mobileSidebarOpen || mobileSidebarMounted) && (
        <div
          onTouchStart={onDrawerTouchStart}
          onTouchEnd={onLeftDrawerTouchEnd}
          className={`lg:hidden fixed inset-0 z-40 flex overflow-hidden transition-opacity duration-300 rs-drawer-ease ${
            mobileSidebarOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
          }`}
        >
          <div
            className={`w-[86vw] max-w-[360px] h-full shadow-2xl transform transition-transform duration-300 rs-drawer-ease ${
              mobileSidebarOpen ? "translate-x-0" : "-translate-x-full"
            }`}
          >
            {sidebarNode}
          </div>
          <div
            className="flex-1 bg-black/50"
            onClick={() => setMobileSidebarOpen(false)}
          />
        </div>
      )}

      {/* Center Column: TopBar + ChatCanvas */}
      <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <TopBar
          projectName={selectedProjectName}
          threadTitle={activeThread?.title || "新对话"}
          selectedEngine={selectedEngine}
          health={health}
          enginesMeta={enginesMeta}
          inspectorOpen={inspectorOpen}
          changedCount={gitStatus?.files?.length || 0}
          activeRunCount={activeRuns.length}
          assistantPendingCount={assistantPendingCount}
          canDeleteThread={Boolean(activeThread)}
          threadPatrol={activeThreadPatrol}
          onSelectEngine={handleSelectEngine}
          onOpenQuota={() => {
            setQuotaOpen(true);
            refreshEnginesMeta(true);
          }}
          onOpenThreadPatrol={() => setThreadPatrolOpen(true)}
          onOpenAssistantPanel={handleOpenAssistantPanel}
          onDeleteActiveThread={() => {
            if (activeThread) handleDeleteThread(activeThread.id);
          }}
          onToggleSidebar={() => {
            if (window.innerWidth < 1024) setMobileSidebarOpen((v) => !v);
            else setDesktopSidebarOpen((v) => !v);
          }}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
        />

        <ChatCanvas
          threadId={activeThread?.id || null}
          threadTitle={activeThread?.title}
          projects={projects}
          selectedProjectPath={selectedProjectPath}
          projectName={selectedProjectName}
          messages={activeThread?.messages || []}
          selectedEngine={selectedEngine}
          availableModels={enginesMeta?.engines?.[selectedEngine]?.models || []}
          selectedModel={selectedModels[selectedEngine] || ""}
          selectedEffort={selectedEfforts[selectedEngine] || ""}
          mode={mode}
          isStreaming={Boolean(activeThreadRunId)}
          uploading={uploading}
          pendingAttachments={pendingAttachments}
          onSelectProject={handleSelectProject}
          onCreateProject={handleCreateProject}
          onCreateWorktree={handleCreateWorktree}
          onSelectEngine={handleSelectEngine}
          onSelectModel={handleSelectModel}
          onSelectEffort={handleSelectEffort}
          onChangeMode={setMode}
          onSend={handleSend}
          onStop={handleStop}
          onUploadFiles={handleUploadFiles}
          onRemoveAttachment={(p) =>
            setPendingAttachments((prev) => prev.filter((a) => a.path !== p))
          }
          onOpenWorkspaceFile={handleOpenWorkspaceFile}
          onPreviewImage={handlePreviewImage}
          onPreviewPdf={handlePreviewPdf}
          onDownloadFile={handleDownloadFile}
        />
      </main>

      {/* Desktop Right Auxiliary Inspector */}
      {!isMobileViewport && inspectorOpen && (
        <div className="hidden lg:block w-[356px] xl:w-[392px] max-w-[42vw] shrink-0 h-full overflow-hidden">
          <InspectorPane
            userRole={user.role}
            projectPath={selectedProjectPath}
            gitStatus={gitStatus}
            activeRuns={activeRuns}
            enginesMeta={enginesMeta}
            shortcuts={health?.shortcuts}
            activeTab={inspectorTab}
            assistantPendingCount={assistantPendingCount}
            assistantRefreshTrigger={assistantRefreshTick}
            fileNavTarget={fileNavTarget}
            onTabChange={setInspectorTab}
            onOpenAssistantChat={handleOpenAssistantChat}
            onOpenNotify={() => setNotifyOpen(true)}
            onRefreshGit={() => refreshGit(selectedProjectPath)}
            onSelectProject={handleSelectProject}
            onRefreshProjects={refreshProjects}
            onJumpToThread={handleSelectThread}
            onStopRun={handleStopSpecificRun}
            onPreviewImage={handlePreviewImage}
            onPreviewPdf={handlePreviewPdf}
            onDownloadFile={handleDownloadFile}
            onClose={() => setInspectorOpen(false)}
          />
        </div>
      )}

      {/* Mobile Right Inspector — Full-Screen Native Push Sheet, mounted on demand to save iOS RAM/GPU */}
      {isMobileViewport && (inspectorOpen || mobileInspectorMounted) && (
        <div
          onTouchStart={onDrawerTouchStart}
          onTouchEnd={onRightDrawerTouchEnd}
          className={`lg:hidden fixed inset-0 z-40 overflow-hidden ${
            inspectorOpen ? "pointer-events-auto" : "pointer-events-none"
          }`}
        >
          <div
            className={`w-full h-full shadow-2xl transform transition-transform duration-300 rs-drawer-ease ${
              inspectorOpen ? "translate-x-0" : "translate-x-full"
            }`}
          >
            <InspectorPane
              userRole={user.role}
              projectPath={selectedProjectPath}
              gitStatus={gitStatus}
              activeRuns={activeRuns}
              enginesMeta={enginesMeta}
              shortcuts={health?.shortcuts}
              activeTab={inspectorTab}
              assistantPendingCount={assistantPendingCount}
              assistantRefreshTrigger={assistantRefreshTick}
              fileNavTarget={fileNavTarget}
              onTabChange={setInspectorTab}
              onOpenAssistantChat={handleOpenAssistantChat}
              onOpenNotify={() => setNotifyOpen(true)}
              onRefreshGit={() => refreshGit(selectedProjectPath)}
              onSelectProject={(p) => {
                setInspectorOpen(false);
                handleSelectProject(p);
              }}
              onRefreshProjects={refreshProjects}
              onJumpToThread={(id) => {
                setInspectorOpen(false);
                handleSelectThread(id);
              }}
              onStopRun={handleStopSpecificRun}
              onPreviewImage={handlePreviewImage}
              onPreviewPdf={handlePreviewPdf}
              onDownloadFile={handleDownloadFile}
              onClose={() => setInspectorOpen(false)}
            />
          </div>
        </div>
      )}

      {lightboxImage && (
        <ImageLightbox
          url={lightboxImage.url}
          downloadUrl={lightboxImage.downloadUrl}
          name={lightboxImage.name}
          onClose={() => setLightboxImage(null)}
          onNeedTapShare={(file) => setPendingShareFile(file)}
        />
      )}

      {lightboxPdf && (
        <PdfLightbox
          url={lightboxPdf.url}
          downloadUrl={lightboxPdf.downloadUrl}
          name={lightboxPdf.name}
          onClose={() => setLightboxPdf(null)}
          onNeedTapShare={(file) => setPendingShareFile(file)}
        />
      )}

      {downloadBusyName && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[70] rounded-full px-4 py-2 text-[13px] bg-slate-900/95 text-white border border-white/15 shadow-2xl flex items-center gap-2 max-w-[90vw]">
          <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse shrink-0" />
          <span className="truncate">正在准备 {downloadBusyName} ...</span>
        </div>
      )}

      {pendingShareFile && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[70] rounded-2xl px-4 py-2.5 text-[13px] bg-slate-900/95 text-white border border-white/20 shadow-2xl flex items-center gap-3 max-w-[92vw]">
          <span className="truncate max-w-[180px] font-mono text-[12px]">
            {pendingShareFile.name}
          </span>
          <button
            type="button"
            onClick={() => {
              const file = pendingShareFile;
              setPendingShareFile(null);
              const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
              if (nav.share && nav.canShare?.({ files: [file] })) {
                void nav.share({ files: [file], title: file.name }).catch(() => {});
              }
            }}
            className="rounded-xl px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-medium shrink-0 cursor-pointer"
          >
            保存 / 分享
          </button>
          <button
            type="button"
            onClick={() => setPendingShareFile(null)}
            className="text-white/60 hover:text-white px-1 cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {notifyOpen && <NotifyModal onClose={() => setNotifyOpen(false)} />}
      {quotaOpen && (
        <QuotaModal
          meta={enginesMeta}
          loading={quotaLoading}
          onRefresh={() => refreshEnginesMeta(true)}
          onClose={() => setQuotaOpen(false)}
        />
      )}
      {threadPatrolOpen && activeThread && (
        <ThreadPatrolModal
          thread={activeThread}
          selectedEngine={selectedEngine}
          selectedModel={selectedModels[selectedEngine] || ""}
          existing={activeThreadPatrol}
          onChanged={async () => {
            await refreshSchedules();
            await refreshActiveRuns();
          }}
          onClose={() => setThreadPatrolOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
