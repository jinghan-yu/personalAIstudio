import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  File,
  FileCode2,
  Folder,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, withAuthUrl } from "../api";
import type {
  ActiveRunInfo,
  EnginesMetaResponse,
  FileContentResponse,
  FileEntry,
  GitStatusResponse,
  TerminalExecResult,
  UserRole,
  WorktreeInfo,
} from "../types";
import { AssistantPanel } from "./AssistantPanel";
import { EnginePill } from "./EngineBadge";
import { PatrolPanel } from "./PatrolPanel";

export type InspectorTab = "assistant" | "files" | "changes" | "terminal" | "patrol" | "tasks";

interface InspectorPaneProps {
  userRole: UserRole;
  projectPath: string;
  gitStatus: GitStatusResponse | null;
  activeRuns: ActiveRunInfo[];
  enginesMeta: EnginesMetaResponse | null;
  shortcuts?: Array<{ label: string; cmd: string }>;
  activeTab?: InspectorTab;
  assistantPendingCount?: number;
  assistantRefreshTrigger?: number;
  fileNavTarget?: { path: string; isDir: boolean; seq: number } | null;
  onTabChange?: (tab: InspectorTab) => void;
  onOpenAssistantChat: () => void;
  onOpenNotify: () => void;
  onRefreshGit: () => void;
  onSelectProject: (path: string) => void;
  onRefreshProjects: () => void;
  onJumpToThread: (threadId: string) => void;
  onStopRun: (runId: string) => void;
  onPreviewImage?: (url: string, name: string, downloadUrl: string) => void;
  onPreviewPdf?: (url: string, name: string, downloadUrl: string) => void;
  onDownloadFile?: (downloadUrl: string, name: string) => void;
  onClose: () => void;
}

const DEFAULT_SHORTCUTS = [
  { label: "Git 状态", cmd: "git status -sb" },
  { label: "磁盘余量", cmd: "df -h ~" },
  { label: "GPU 状态", cmd: "nvidia-smi 2>/dev/null || echo 'No NVIDIA GPU'" },
  { label: "系统负载", cmd: "uptime" },
];

function DiffView({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return (
      <div className="p-4 text-[12px] text-center" style={{ color: "var(--text-muted)" }}>
        无内容变更
      </div>
    );
  }
  const lines = diff.split("\n");
  return (
    <pre
      className="m-0 p-3 text-[11.5px] leading-[1.55] font-mono overflow-x-auto"
      style={{ backgroundColor: "var(--code-bg)" }}
    >
      {lines.map((line, i) => {
        let color = "#cbd5e1";
        let bg = "transparent";
        if (line.startsWith("+") && !line.startsWith("+++")) {
          color = "#4ade80";
          bg = "rgba(74, 222, 128, 0.11)";
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          color = "#f87171";
          bg = "rgba(248, 113, 113, 0.11)";
        } else if (line.startsWith("@@")) {
          color = "#60a5fa";
          bg = "rgba(96, 165, 250, 0.1)";
        } else if (line.startsWith("diff ") || line.startsWith("+++") || line.startsWith("---")) {
          color = "#94a3b8";
        }
        return (
          <div key={i} style={{ color, backgroundColor: bg }} className="px-1.5 whitespace-pre">
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

interface TermHistoryItem {
  id: number;
  command: string;
  result: TerminalExecResult;
}

interface ActiveUploadState {
  filename: string;
  index: number;
  totalFiles: number;
  loaded: number;
  total: number;
  percent: number;
  speedBps: number;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatEta(remainingBytes: number, speedBps: number): string {
  if (!Number.isFinite(speedBps) || speedBps <= 1024 || remainingBytes <= 0) return "";
  const sec = Math.ceil(remainingBytes / speedBps);
  if (sec < 60) return `剩余 ~${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `剩余 ~${min}m${rem > 0 ? `${rem}s` : ""}`;
}

export const InspectorPane = React.memo(function InspectorPane({
  userRole,
  projectPath,
  gitStatus,
  activeRuns,
  enginesMeta,
  shortcuts,
  activeTab,
  assistantPendingCount = 0,
  assistantRefreshTrigger = 0,
  fileNavTarget,
  onTabChange,
  onOpenAssistantChat,
  onOpenNotify,
  onRefreshGit,
  onSelectProject,
  onRefreshProjects,
  onJumpToThread,
  onStopRun,
  onPreviewImage,
  onPreviewPdf,
  onDownloadFile,
  onClose,
}: InspectorPaneProps) {
  const [internalTab, setInternalTab] = useState<InspectorTab>("assistant");
  const tab = activeTab ?? internalTab;
  const setTab = (next: InspectorTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };

  // Git Diff & Worktrees state
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState<string>("");
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);

  // File Explorer state
  const [currentDir, setCurrentDir] = useState<string>(projectPath);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loadingTree, setLoadingTree] = useState(false);
  const [previewFile, setPreviewFile] = useState<FileContentResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [uploadState, setUploadState] = useState<ActiveUploadState | null>(null);
  const [uploadNotice, setUploadNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [fileDragOver, setFileDragOver] = useState(false);
  const fileUploadInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<(() => void) | null>(null);

  // Admin Terminal state
  const [termCmd, setTermCmd] = useState("");
  const [termRunning, setTermRunning] = useState(false);
  const [termHistory, setTermHistory] = useState<TermHistoryItem[]>([]);

  useEffect(() => {
    setCurrentDir(projectPath);
    setPreviewFile(null);
    setSelectedDiffFile(null);
    setDiffText("");
  }, [projectPath]);

  // Jump directly to a workspace file or directory clicked in chat Markdown links
  useEffect(() => {
    if (!fileNavTarget || !fileNavTarget.path) return;
    if (fileNavTarget.isDir) {
      setPreviewFile(null);
      setCurrentDir(fileNavTarget.path);
      return;
    }
    let alive = true;
    setLoadingPreview(true);
    api
      .fileContent(fileNavTarget.path)
      .then((res) => {
        if (!alive) return;
        setPreviewFile(res);
        const parent = fileNavTarget.path.split("/").slice(0, -1).join("/");
        if (parent && parent.startsWith(projectPath)) setCurrentDir(parent);
      })
      .catch(async (err) => {
        if (!alive) return;
        // Fallback: links to directories without a trailing slash (e.g. file:///.../paper)
        if (projectPath && fileNavTarget.path.startsWith(projectPath)) {
          try {
            const dirRes = await api.fileTree(projectPath, fileNavTarget.path);
            if (!alive) return;
            setPreviewFile(null);
            setEntries(dirRes.entries);
            setCurrentDir(dirRes.cwd);
            return;
          } catch {
            // not a readable directory inside current project
          }
        }
        setPreviewFile({
          path: fileNavTarget.path,
          name: fileNavTarget.path.split("/").pop() || fileNavTarget.path,
          mimeType: "text/plain",
          isBinary: false,
          size: 0,
          content: err instanceof Error ? err.message : "无法读取该文件",
        });
      })
      .finally(() => {
        if (alive) setLoadingPreview(false);
      });
    return () => {
      alive = false;
    };
  }, [fileNavTarget, projectPath]);

  const loadTree = async (dir: string) => {
    if (!projectPath) return;
    setLoadingTree(true);
    try {
      const res = await api.fileTree(projectPath, dir);
      setEntries(res.entries);
      setCurrentDir(res.cwd);
    } catch {
      setEntries([]);
    } finally {
      setLoadingTree(false);
    }
  };

  const loadWorktrees = async () => {
    if (!projectPath) return;
    try {
      const res = await api.listWorktrees(projectPath);
      setWorktrees(res.worktrees);
    } catch {
      setWorktrees([]);
    }
  };

  useEffect(() => {
    if (tab === "files" && projectPath) {
      loadTree(currentDir || projectPath);
    }
    if (tab === "changes" && projectPath) {
      loadWorktrees();
    }
  }, [tab, projectPath, currentDir]);

  const openFilePreview = async (entry: FileEntry) => {
    if (entry.type === "dir") {
      setPreviewFile(null);
      setCurrentDir(entry.path);
      return;
    }
    if (/\.pdf$/i.test(entry.name) && onPreviewPdf) {
      const rawUrl = withAuthUrl(`/api/files/raw?path=${encodeURIComponent(entry.path)}`);
      const dlUrl = withAuthUrl(`/api/files/raw?path=${encodeURIComponent(entry.path)}&download=1`);
      onPreviewPdf(rawUrl, entry.name, dlUrl);
      return;
    }
    setLoadingPreview(true);
    try {
      const res = await api.fileContent(entry.path);
      setPreviewFile(res);
    } catch (err) {
      setPreviewFile({
        path: entry.path,
        name: entry.name,
        mimeType: "text/plain",
        isBinary: false,
        size: 0,
        content: err instanceof Error ? err.message : "无法读取文件",
      });
    } finally {
      setLoadingPreview(false);
    }
  };

  const openGitDiff = async (file: string) => {
    setSelectedDiffFile(file);
    setLoadingDiff(true);
    try {
      const res = await api.gitDiff(projectPath, file);
      setDiffText(res.diff);
    } catch {
      setDiffText("");
    } finally {
      setLoadingDiff(false);
    }
  };

  const removeWorktree = async (wtPath: string) => {
    if (!window.confirm(`确定移除并行 Worktree:\n${wtPath}？`)) return;
    try {
      await api.deleteWorktree(projectPath, wtPath);
      await loadWorktrees();
      onRefreshProjects();
    } catch (err) {
      alert(err instanceof Error ? err.message : "移除失败");
    }
  };

  const runTerminalCommand = async (cmdStr: string) => {
    const trimmed = cmdStr.trim();
    if (!trimmed || !projectPath || termRunning) return;
    setTermRunning(true);
    try {
      const result = await api.terminalExec(projectPath, trimmed);
      setTermHistory((prev) => [{ id: Date.now(), command: trimmed, result }, ...prev].slice(0, 20));
    } catch (err) {
      setTermHistory((prev) =>
        [
          {
            id: Date.now(),
            command: trimmed,
            result: {
              exitCode: 1,
              stdout: "",
              stderr: err instanceof Error ? err.message : "执行失败",
              durationMs: 0,
            },
          },
          ...prev,
        ].slice(0, 20)
      );
    } finally {
      setTermRunning(false);
    }
  };

  const canGoUp = currentDir && currentDir !== projectPath && currentDir.startsWith(projectPath);
  const goUp = () => {
    if (!canGoUp) return;
    const parent = currentDir.split("/").slice(0, -1).join("/") || projectPath;
    setCurrentDir(parent.length < projectPath.length ? projectPath : parent);
    setPreviewFile(null);
  };

  const handleStreamUploads = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length || !projectPath || uploadState) return;
    setUploadNotice(null);
    const targetDir = currentDir || projectPath;
    let uploadedCount = 0;
    let lastUploadedName = "";
    let lastUploadedSize = 0;

    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      setUploadState({
        filename: f.name,
        index: i + 1,
        totalFiles: list.length,
        loaded: 0,
        total: f.size || 1,
        percent: 0,
        speedBps: 0,
      });

      const handle = api.uploadFileStream(projectPath, targetDir, f, (p) => {
        setUploadState((prev) =>
          prev
            ? {
                ...prev,
                loaded: p.loaded,
                total: p.total,
                percent: p.percent,
                speedBps: p.speedBps,
              }
            : prev
        );
      });
      uploadAbortRef.current = handle.abort;

      try {
        const res = await handle.promise;
        uploadedCount += 1;
        lastUploadedName = res.file.name;
        lastUploadedSize = res.file.size;
      } catch (err) {
        uploadAbortRef.current = null;
        setUploadState(null);
        setUploadNotice({
          ok: false,
          text: err instanceof Error ? err.message : "上传失败",
        });
        if (uploadedCount > 0) await loadTree(targetDir);
        return;
      }
    }

    uploadAbortRef.current = null;
    setUploadState(null);
    await loadTree(targetDir);
    setUploadNotice({
      ok: true,
      text:
        uploadedCount === 1
          ? `已上传 ${lastUploadedName} (${formatBytes(lastUploadedSize)})`
          : `已成功上传 ${uploadedCount} 个文件到当前目录`,
    });
  };

  const tabs: Array<{ id: InspectorTab; label: string; shortLabel: string; badge?: number; icon: any }> = [
    {
      id: "assistant",
      label: `助理${assistantPendingCount > 0 ? ` (${assistantPendingCount})` : ""}`,
      shortLabel: "助理",
      badge: assistantPendingCount || undefined,
      icon: Sparkles,
    },
    { id: "patrol", label: "巡检", shortLabel: "巡检", icon: Clock },
    { id: "files", label: "文件", shortLabel: "文件", icon: Folder },
    {
      id: "changes",
      label: `变更${gitStatus?.files?.length ? ` (${gitStatus.files.length})` : ""}`,
      shortLabel: "变更",
      badge: gitStatus?.files?.length || undefined,
      icon: GitBranch,
    },
    ...(userRole === "admin"
      ? [{ id: "terminal" as const, label: "终端", shortLabel: "终端", icon: Terminal }]
      : []),
    {
      id: "tasks",
      label: `任务${activeRuns.length ? ` (${activeRuns.length})` : ""}`,
      shortLabel: "任务",
      badge: activeRuns.length || undefined,
      icon: Activity,
    },
  ];

  const activeTabObj = tabs.find((t) => t.id === tab) || tabs[0];

  return (
    <aside
      className="h-full w-full min-w-0 flex flex-col overflow-hidden pt-safe pb-safe"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderLeft: "1px solid var(--border-subtle)",
      }}
    >
      {/* Mobile Native iOS Nav Bar + Full-Width Zero-Overflow Tab Grid */}
      <div className="lg:hidden shrink-0" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
        <div className="h-[46px] px-2 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl text-[15px] font-medium text-blue-400 active:opacity-70 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>返回</span>
          </button>
          <span className="text-[16px] font-semibold tracking-tight">{activeTabObj.shortLabel}</span>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            className="w-9 h-9 rounded-xl flex items-center justify-center hover:bg-white/10 active:scale-95 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div
          className={`grid ${tabs.length === 6 ? "grid-cols-6" : "grid-cols-5"} gap-1 px-2 pb-2`}
        >
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className="relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--bg-surface)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-muted)",
                  border: active ? "1px solid var(--border-subtle)" : "1px solid transparent",
                }}
              >
                <Icon className="w-[18px] h-[18px]" />
                <span className="text-[11px] font-medium leading-tight">{item.shortLabel}</span>
                {item.badge && item.badge > 0 && (
                  <span className="absolute top-1 right-1.5 min-w-[14px] h-[14px] px-1 rounded-full bg-blue-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                    {item.badge > 9 ? "9+" : item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop Zero-Overflow Compact Tabs Header (all tabs + close always visible) */}
      <div
        className="hidden lg:flex px-2 py-1.5 items-center gap-1 shrink-0 min-w-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div
          className={`grid ${tabs.length === 6 ? "grid-cols-6" : "grid-cols-5"} gap-0.5 flex-1 min-w-0`}
        >
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                onClick={() => setTab(item.id)}
                className="relative flex flex-col items-center justify-center gap-0.5 rounded-lg py-1 px-0.5 text-[10.5px] font-medium transition-colors cursor-pointer min-w-0"
                style={{
                  backgroundColor: active ? "var(--bg-surface)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  border: active ? "1px solid var(--border-subtle)" : "1px solid transparent",
                }}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-full leading-tight">{item.shortLabel}</span>
                {item.badge && item.badge > 0 && (
                  <span className="absolute top-0.5 right-0.5 min-w-[13px] h-[13px] px-0.5 rounded-full bg-blue-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                    {item.badge > 9 ? "9+" : item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onClose}
          title="关闭面板"
          className="p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Tab 0: Personal Assistant */}
      {tab === "assistant" && (
        <div className="flex-1 min-h-0 min-w-0 w-full overflow-hidden">
          <AssistantPanel
            enginesMeta={enginesMeta}
            refreshTrigger={assistantRefreshTrigger}
            onOpenAssistantChat={onOpenAssistantChat}
            onOpenNotify={onOpenNotify}
          />
        </div>
      )}

      {/* Tab 1: Remote File Explorer & Streaming Large-File Upload */}
      {tab === "files" && (
        <div
          className="flex-1 flex flex-col min-h-0 min-w-0 w-full overflow-hidden relative"
          onDragOver={(e) => {
            if (previewFile) return;
            e.preventDefault();
            setFileDragOver(true);
          }}
          onDragLeave={() => setFileDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setFileDragOver(false);
            if (!previewFile && e.dataTransfer?.files?.length) {
              void handleStreamUploads(e.dataTransfer.files);
            }
          }}
        >
          {fileDragOver && (
            <div className="absolute inset-2 z-20 rounded-2xl border-2 border-dashed border-blue-400 bg-blue-500/15 backdrop-blur-xs flex items-center justify-center pointer-events-none">
              <div className="text-[13.5px] font-medium text-blue-300 px-4 text-center">
                松手即流式上传大文件 / 模型权重到当前目录
              </div>
            </div>
          )}

          <input
            ref={fileUploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleStreamUploads(e.target.files);
                e.target.value = "";
              }
            }}
          />

          <div
            className="px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]"
            style={{
              borderBottom: "1px solid var(--border-subtle)",
              color: "var(--text-muted)",
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {previewFile ? (
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="inline-flex items-center gap-1 text-blue-400 hover:underline cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>返回列表</span>
                </button>
              ) : canGoUp ? (
                <button
                  type="button"
                  onClick={goUp}
                  className="inline-flex items-center gap-1 text-blue-400 hover:underline cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>上级</span>
                </button>
              ) : null}
              <span className="truncate font-mono">
                {previewFile ? previewFile.name : currentDir.replace(projectPath, "") || "/"}
              </span>
            </div>

            {previewFile ? (
              <button
                type="button"
                onClick={() => {
                  const dlUrl = withAuthUrl(
                    `/api/files/raw?path=${encodeURIComponent(previewFile.path)}&download=1`
                  );
                  onDownloadFile?.(dlUrl, previewFile.name);
                }}
                title={`下载 ${previewFile.name}`}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium bg-blue-600/90 hover:bg-blue-500 text-white transition-colors cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>下载</span>
              </button>
            ) : (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={Boolean(uploadState)}
                  onClick={() => fileUploadInputRef.current?.click()}
                  title="流式上传大文件 / 模型权重到当前目录（支持数 GB）"
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer disabled:opacity-45"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>上传</span>
                </button>
                <button
                  type="button"
                  onClick={() => loadTree(currentDir)}
                  className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer shrink-0"
                  title="刷新目录"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingTree ? "animate-spin" : ""}`} />
                </button>
              </div>
            )}
          </div>

          {/* Live Streaming Upload Progress Card */}
          {uploadState && (
            <div
              className="mx-2.5 mt-2.5 rounded-xl p-3 space-y-2 shrink-0"
              style={{
                backgroundColor: "rgba(59, 130, 246, 0.1)",
                border: "1px solid rgba(59, 130, 246, 0.32)",
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
                  <span className="font-medium truncate" style={{ color: "var(--text-primary)" }}>
                    {uploadState.totalFiles > 1
                      ? `[${uploadState.index}/${uploadState.totalFiles}] `
                      : ""}
                    {uploadState.filename}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => uploadAbortRef.current?.()}
                  className="inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[11px] bg-red-500/15 hover:bg-red-500/25 text-red-400 cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                  <span>取消</span>
                </button>
              </div>

              <div className="w-full h-2 rounded-full overflow-hidden bg-slate-500/25">
                <div
                  className="h-full rounded-full bg-blue-500 transition-[width] duration-150"
                  style={{ width: `${uploadState.percent}%` }}
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] font-mono" style={{ color: "var(--text-secondary)" }}>
                <span>
                  {formatBytes(uploadState.loaded)} / {formatBytes(uploadState.total)} ({uploadState.percent}%)
                </span>
                <span>
                  {uploadState.speedBps > 0 ? `${formatBytes(uploadState.speedBps)}/s` : "准备中"}
                  {uploadState.speedBps > 0 && uploadState.total > uploadState.loaded
                    ? ` · ${formatEta(uploadState.total - uploadState.loaded, uploadState.speedBps)}`
                    : ""}
                </span>
              </div>
            </div>
          )}

          {uploadNotice && !uploadState && (
            <div
              className={`mx-2.5 mt-2.5 rounded-xl px-3 py-2 text-[12px] flex items-center justify-between gap-2 shrink-0 ${
                uploadNotice.ok
                  ? "bg-emerald-500/12 border border-emerald-500/30 text-emerald-400"
                  : "bg-red-500/12 border border-red-500/30 text-red-400"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                {uploadNotice.ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                <span className="truncate">{uploadNotice.text}</span>
              </span>
              <button
                type="button"
                onClick={() => setUploadNotice(null)}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            {loadingPreview ? (
              <div className="p-8 flex items-center justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
              </div>
            ) : previewFile ? (
              <div className="h-full flex flex-col">
                {previewFile.isBinary && previewFile.mimeType.startsWith("image/") && previewFile.url ? (
                  <div className="p-4 flex items-center justify-center">
                    <img
                      src={withAuthUrl(previewFile.url)}
                      alt={previewFile.name}
                      onClick={() => {
                        if (!previewFile.url) return;
                        onPreviewImage?.(
                          withAuthUrl(previewFile.url),
                          previewFile.name,
                          withAuthUrl(`${previewFile.url}&download=1`)
                        );
                      }}
                      className="max-w-full rounded-xl border shadow cursor-zoom-in"
                      style={{ borderColor: "var(--border-subtle)" }}
                    />
                  </div>
                ) : previewFile.isBinary && previewFile.mimeType === "application/pdf" && previewFile.url ? (
                  <div className="p-6 text-center text-[13px] space-y-3" style={{ color: "var(--text-secondary)" }}>
                    <p className="font-mono text-[12.5px] break-all" style={{ color: "var(--text-primary)" }}>
                      {previewFile.name}
                    </p>
                    <p>PDF 文档（{formatBytes(previewFile.size)}）</p>
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (!previewFile.url) return;
                          onPreviewPdf?.(
                            withAuthUrl(previewFile.url),
                            previewFile.name,
                            withAuthUrl(`${previewFile.url}&download=1`)
                          );
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-[13px] font-medium cursor-pointer"
                      >
                        <span>全屏多页阅读</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onDownloadFile?.(
                            withAuthUrl(`${previewFile.url}&download=1`),
                            previewFile.name
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <Download className="w-4 h-4" />
                        <span>下载</span>
                      </button>
                    </div>
                  </div>
                ) : previewFile.isBinary ? (
                  <div className="p-6 text-center text-[13px] space-y-3" style={{ color: "var(--text-secondary)" }}>
                    <p>二进制 / 权重文件（{formatBytes(previewFile.size)}）</p>
                    {previewFile.url && (
                      <button
                        type="button"
                        onClick={() =>
                          onDownloadFile?.(
                            withAuthUrl(`${previewFile.url}&download=1`),
                            previewFile.name
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-[13px] font-medium cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        <span>下载到本地</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <pre
                    className="m-0 p-3.5 text-[12px] leading-relaxed font-mono whitespace-pre-wrap break-all"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {previewFile.content}
                  </pre>
                )}
              </div>
            ) : entries.length === 0 ? (
              <div className="p-8 text-center text-[12.5px] space-y-2" style={{ color: "var(--text-muted)" }}>
                <div>{loadingTree ? "加载中..." : "空目录"}</div>
                {!loadingTree && (
                  <div className="text-[11.5px]">点右上角「上传」或直接拖拽文件 / 模型权重到这里</div>
                )}
              </div>
            ) : (
              <div className="p-2 space-y-0.5">
                {entries.map((e) => {
                  const isImg = /\.(png|jpe?g|gif|webp|svg)$/i.test(e.name);
                  return (
                    <button
                      key={e.path}
                      type="button"
                      onClick={() => openFilePreview(e)}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] hover:bg-white/8 transition-colors cursor-pointer"
                    >
                      {e.type === "dir" ? (
                        <Folder className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      ) : isImg ? (
                        <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <File className="w-3.5 h-3.5 opacity-70 shrink-0" />
                      )}
                      <span className="truncate flex-1">{e.name}</span>
                      {e.type === "file" && (
                        <span className="text-[10.5px] font-mono shrink-0" style={{ color: "var(--text-muted)" }}>
                          {formatBytes(e.size)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Git Changes, Diff & Worktrees */}
      {tab === "changes" && (
        <div className="flex-1 flex flex-col min-h-0">
          <div
            className="px-3 py-2 flex items-center justify-between text-[11.5px]"
            style={{
              borderBottom: "1px solid var(--border-subtle)",
              color: "var(--text-muted)",
            }}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <GitBranch className="w-3.5 h-3.5 text-blue-400" />
              <span>{gitStatus?.isGit ? gitStatus.branch || "main" : "非 Git 仓库"}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                onRefreshGit();
                loadWorktrees();
              }}
              className="p-1 rounded hover:bg-white/10 cursor-pointer"
              title="刷新 Git 状态"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Active Parallel Worktrees */}
          {worktrees.length > 1 && !selectedDiffFile && (
            <div
              className="px-3 py-2 space-y-1"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <div className="text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                并行 Git Worktrees ({worktrees.length})
              </div>
              {worktrees.map((wt) => (
                <div key={wt.path} className="flex items-center justify-between gap-2 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => onSelectProject(wt.path)}
                    className="truncate text-left hover:text-blue-400 cursor-pointer font-mono"
                    style={{
                      color: wt.path === projectPath ? "#60a5fa" : "var(--text-secondary)",
                    }}
                  >
                    {wt.branch} ({wt.head})
                  </button>
                  {!wt.isMain && (
                    <button
                      type="button"
                      onClick={() => removeWorktree(wt.path)}
                      title="移除 Worktree"
                      className="p-1 rounded hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            {!gitStatus?.isGit ? (
              <div className="p-8 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                当前目录尚未初始化 Git 仓库
              </div>
            ) : gitStatus.files.length === 0 ? (
              <div className="p-8 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                工作区干净，暂无未提交改动
              </div>
            ) : selectedDiffFile ? (
              <div className="flex flex-col h-full">
                <div
                  className="px-3 py-2 flex items-center gap-2 text-[12px]"
                  style={{ borderBottom: "1px solid var(--border-subtle)" }}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedDiffFile(null)}
                    className="inline-flex items-center gap-1 text-blue-400 hover:underline cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>文件列表</span>
                  </button>
                  <span className="font-mono truncate">{selectedDiffFile}</span>
                </div>
                <div className="flex-1 overflow-y-auto">
                  {loadingDiff ? (
                    <div className="p-6 flex justify-center">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                    </div>
                  ) : (
                    <DiffView diff={diffText} />
                  )}
                </div>
              </div>
            ) : (
              <div className="p-2 space-y-0.5">
                {gitStatus.files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => openGitDiff(f.path)}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] hover:bg-white/8 transition-colors cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
                    <span className="truncate flex-1 font-mono">{f.path}</span>
                    <span
                      className={`text-[10.5px] font-mono font-semibold px-1.5 rounded ${
                        f.status.includes("?") || f.status.includes("A")
                          ? "bg-emerald-500/15 text-emerald-400"
                          : f.status.includes("D")
                            ? "bg-red-500/15 text-red-400"
                            : "bg-amber-500/15 text-amber-400"
                      }`}
                    >
                      {f.status.trim()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Admin Quick Terminal & Custom Shortcuts */}
      {tab === "terminal" && userRole === "admin" && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Quick Shortcuts (customizable via TERMINAL_SHORTCUTS or server/data/shortcuts.json) */}
          <div
            className="p-2.5 flex flex-wrap gap-1.5 shrink-0"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            {(shortcuts && shortcuts.length > 0 ? shortcuts : DEFAULT_SHORTCUTS).map((sc) => (
              <button
                key={sc.label}
                type="button"
                disabled={termRunning}
                onClick={() => runTerminalCommand(sc.cmd)}
                className="rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 hover:bg-blue-500/20"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {sc.label}
              </button>
            ))}
          </div>

          {/* Command Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const c = termCmd;
              setTermCmd("");
              runTerminalCommand(c);
            }}
            className="p-2.5 flex items-center gap-1.5 shrink-0"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            <input
              type="text"
              value={termCmd}
              onChange={(e) => setTermCmd(e.target.value)}
              placeholder="输入命令 (在当前项目目录运行)..."
              className="flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-[12.5px] font-mono outline-none"
              style={{
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={termRunning || !termCmd.trim()}
              className="p-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-40 cursor-pointer shrink-0"
              title="运行命令"
            >
              {termRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            </button>
          </form>

          {/* Terminal Output History */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
            {termHistory.length === 0 ? (
              <div className="p-6 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                点上方按钮一键查看 H100 队列与卡时，或在输入框运行任意终端命令
              </div>
            ) : (
              termHistory.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl overflow-hidden border"
                  style={{
                    backgroundColor: "var(--code-bg)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono"
                    style={{
                      borderBottom: "1px solid rgba(255,255,255,0.08)",
                      color: "#94a3b8",
                    }}
                  >
                    <span className="truncate text-slate-200">$ {item.command}</span>
                    <span
                      className={`shrink-0 ${
                        item.result.exitCode === 0 ? "text-emerald-400" : "text-red-400"
                      }`}
                    >
                      {item.result.exitCode === 0 ? "OK" : `exit ${item.result.exitCode}`} ·{" "}
                      {(item.result.durationMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                  <pre className="m-0 p-2.5 text-[11px] leading-relaxed font-mono whitespace-pre-wrap break-all text-slate-200 max-h-[300px] overflow-y-auto">
                    {item.result.stdout || item.result.stderr || "(无输出)"}
                    {item.result.stdout && item.result.stderr ? `\n--- stderr ---\n${item.result.stderr}` : ""}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 4: Scheduled Patrols */}
      {tab === "patrol" && (
        <PatrolPanel
          userRole={userRole}
          projectPath={projectPath}
          onJumpToThread={onJumpToThread}
        />
      )}

      {/* Tab 5: Active Background Tasks */}
      {tab === "tasks" && (
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {activeRuns.length === 0 ? (
            <div className="p-8 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
              当前没有正在运行的后台任务
            </div>
          ) : (
            activeRuns.map((run) => (
              <div
                key={run.runId}
                className="rounded-xl p-3 space-y-2"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <EnginePill engine={run.engine} compact />
                  <span className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    {run.status === "queued" ? "排队中" : "运行中"}
                  </span>
                </div>
                <div className="text-[12.5px] font-medium truncate">{run.threadTitle}</div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onJumpToThread(run.threadId)}
                    className="text-[11.5px] text-blue-400 hover:underline cursor-pointer"
                  >
                    进入对话
                  </button>
                  <button
                    type="button"
                    onClick={() => onStopRun(run.runId)}
                    className="inline-flex items-center gap-1 text-[11.5px] text-red-400 hover:underline cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    停止
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
});
