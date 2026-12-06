import React, { useMemo, useState } from "react";
import {
  Bell,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderPlus,
  Gauge,
  LogOut,
  Moon,
  Pin,
  Plus,
  Search,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import type { EngineId, HealthInfo, ProjectInfo, ThreadSummary, UserInfo } from "../types";
import { EngineIcon } from "./EngineBadge";

interface SidebarProps {
  user: UserInfo;
  health: HealthInfo | null;
  projects: ProjectInfo[];
  selectedProjectPath: string;
  threads: ThreadSummary[];
  activeThreadId: string | null;
  activeRunThreadIds: Set<string>;
  assistantPendingCount: number;
  darkMode: boolean;
  onToggleTheme: () => void;
  onSelectProject: (projectPath: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onSelectThread: (threadId: string) => void;
  onNewThread: (projectPath?: string) => void;
  onOpenAssistantChat: () => void;
  onOpenAssistantPanel: () => void;
  onOpenQuota: () => void;
  onTogglePin: (thread: ThreadSummary) => void;
  onDeleteThread: (threadId: string) => void;
  onOpenNotify: () => void;
  onLogout: () => void;
  onCloseMobile?: () => void;
}

export function Sidebar({
  user,
  health,
  projects,
  selectedProjectPath,
  threads,
  activeThreadId,
  activeRunThreadIds,
  assistantPendingCount,
  darkMode,
  onToggleTheme,
  onSelectProject,
  onCreateProject,
  onSelectThread,
  onNewThread,
  onOpenAssistantChat,
  onOpenAssistantPanel,
  onOpenQuota,
  onTogglePin,
  onDeleteThread,
  onOpenNotify,
  onLogout,
  onCloseMobile,
}: SidebarProps) {
  const [search, setSearch] = useState("");
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [projErr, setProjErr] = useState<string | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Order non-root project folders first, then roots
  const orderedProjects = useMemo(() => {
    return [...projects].sort((a, b) => {
      if (a.isRoot !== b.isRoot) return a.isRoot ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }, [projects]);

  const filteredThreads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return threads.filter((t) => {
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.lastMessagePreview || "").toLowerCase().includes(q) ||
        t.projectPath.toLowerCase().includes(q)
      );
    });
  }, [threads, search]);

  const threadsByProject = useMemo(() => {
    const map = new Map<string, ThreadSummary[]>();
    for (const t of filteredThreads) {
      const list = map.get(t.projectPath) || [];
      list.push(t);
      map.set(t.projectPath, list);
    }
    return map;
  }, [filteredThreads]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newProjName.trim();
    if (!name) return;
    setProjErr(null);
    try {
      await onCreateProject(name);
      setNewProjName("");
      setCreatingProj(false);
    } catch (err) {
      setProjErr(err instanceof Error ? err.message : "创建失败");
    }
  };

  const toggleCollapse = (projPath: string) => {
    setCollapsedProjects((prev) => ({ ...prev, [projPath]: !prev[projPath] }));
  };

  const requestDelete = (e: React.MouseEvent, threadId: string) => {
    e.stopPropagation();
    if (confirmDeleteId === threadId) {
      setConfirmDeleteId(null);
      onDeleteThread(threadId);
    } else {
      setConfirmDeleteId(threadId);
    }
  };

  return (
    <aside
      className="h-full w-full flex flex-col select-none pt-safe pb-safe"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderRight: "1px solid var(--border-subtle)",
      }}
      onClick={() => {
        if (confirmDeleteId) setConfirmDeleteId(null);
      }}
    >
      {/* Top Header */}
      <div className="px-4 lg:px-3.5 pt-4 lg:pt-3.5 pb-3 lg:pb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <img src="/icon.svg" alt="logo" className="w-8 h-8 lg:w-7 lg:h-7 rounded-xl lg:rounded-lg shrink-0" />
          <div className="min-w-0">
            <div className="text-[15.5px] lg:text-[13.5px] font-semibold tracking-tight truncate">
              Research Studio
            </div>
            <div className="flex items-center gap-1.5 text-[11.5px] lg:text-[10.5px]" style={{ color: "var(--text-muted)" }}>
              <span
                className={`w-2 h-2 lg:w-1.5 lg:h-1.5 rounded-full ${
                  health?.ok ? "bg-emerald-400" : "bg-amber-400"
                }`}
              />
              <span className="truncate">{health?.hostname || "Self-hosted"}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onNewThread()}
            title="新建对话"
            className="inline-flex items-center gap-1.5 rounded-xl lg:rounded-lg px-3 lg:px-2.5 py-2 lg:py-1.5 text-[13.5px] lg:text-[12px] font-medium active:scale-95 transition-all cursor-pointer"
            style={{
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <Plus className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
            <span>新对话</span>
          </button>

          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden p-2 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
      </div>

      {/* Personal Assistant Quick Entry Card */}
      <div className="px-3.5 lg:px-3 pb-2.5">
        <div
          className="flex items-center gap-1.5 rounded-2xl p-1.5 transition-colors"
          style={{
            backgroundColor: "rgba(245, 158, 11, 0.08)",
            border: "1px solid rgba(245, 158, 11, 0.24)",
          }}
        >
          <button
            type="button"
            onClick={onOpenAssistantChat}
            className="flex items-center gap-2.5 flex-1 min-w-0 px-2 py-1.5 rounded-xl hover:bg-white/5 active:scale-[0.99] transition-all text-left cursor-pointer"
          >
            <div className="w-8 h-8 lg:w-7 lg:h-7 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[14px] lg:text-[12.5px] font-semibold truncate">个人事务助理</div>
              <div className="text-[11.5px] lg:text-[10.5px] truncate" style={{ color: "var(--text-muted)" }}>
                {assistantPendingCount > 0 ? `${assistantPendingCount} 项待办 · 每日自动提醒` : "记录日程 · 每日提醒"}
              </div>
            </div>
          </button>
          <button
            type="button"
            onClick={onOpenAssistantPanel}
            title="查看事务表与提醒设置"
            className="p-2.5 lg:p-2 rounded-xl hover:bg-amber-500/15 text-amber-400 transition-colors cursor-pointer shrink-0"
          >
            <CalendarDays className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Search + New Folder */}
      <div className="px-3.5 lg:px-3 pt-0.5 pb-2.5 space-y-2">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 lg:w-3.5 lg:h-3.5 absolute left-3 lg:left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索项目或对话..."
              className="w-full rounded-xl lg:rounded-lg pl-9 lg:pl-8 pr-3 py-2.5 lg:py-1.5 text-[15px] lg:text-[12.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setCreatingProj((v) => !v);
              setProjErr(null);
            }}
            title="新建项目文件夹"
            className="p-2.5 lg:p-1.5 rounded-xl lg:rounded-lg hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <FolderPlus className="w-5 h-5 lg:w-4 lg:h-4" />
          </button>
        </div>

        {creatingProj && (
          <form onSubmit={handleCreateProject} className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder="新项目名 (如 paper-2026)"
                className="flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-[12.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-strong)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="submit"
                className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
              >
                创建
              </button>
            </div>
            {projErr && <div className="text-[11px] text-red-400 px-1">{projErr}</div>}
          </form>
        )}
      </div>

      {/* Codex / AGY style Project-Grouped Conversations */}
      <div
        className="flex-1 overflow-y-auto px-2 py-2 space-y-2.5"
        style={{ borderTop: "1px solid var(--border-subtle)" }}
      >
        {orderedProjects.map((proj) => {
          const projThreads = threadsByProject.get(proj.path) || [];
          const isSelectedProj = proj.path === selectedProjectPath;
          const isCollapsed = Boolean(collapsedProjects[proj.path]) && !search.trim();

          return (
            <div key={proj.path} className="space-y-0.5">
              {/* Project Group Header */}
              <div
                className="group flex items-center gap-1.5 rounded-xl lg:rounded-lg px-2.5 lg:px-2 py-2 lg:py-1.5 transition-colors"
                style={{
                  backgroundColor: isSelectedProj ? "var(--bg-surface-2)" : "transparent",
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleCollapse(proj.path)}
                  className="p-1 lg:p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
                  ) : (
                    <ChevronDown className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onSelectProject(proj.path)}
                  className="flex items-center gap-2 lg:gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  {proj.isGit ? (
                    <FolderGit2 className="w-4 h-4 lg:w-3.5 lg:h-3.5 shrink-0 text-blue-400" />
                  ) : (
                    <Folder className="w-4 h-4 lg:w-3.5 lg:h-3.5 shrink-0 opacity-75" />
                  )}
                  <span
                    className="text-[14px] lg:text-[12.5px] font-semibold truncate"
                    style={{
                      color: isSelectedProj ? "var(--text-primary)" : "var(--text-secondary)",
                    }}
                  >
                    {proj.isRoot ? `${proj.name} (根目录)` : proj.name}
                  </span>
                  {projThreads.length > 0 && (
                    <span className="text-[11.5px] lg:text-[10.5px] font-mono shrink-0" style={{ color: "var(--text-muted)" }}>
                      {projThreads.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  title={`在 ${proj.name} 中新建对话`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewThread(proj.path);
                  }}
                  className="p-1.5 lg:p-1 rounded-lg lg:rounded-md hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  <Plus className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
                </button>
              </div>

              {/* Project Conversations */}
              {!isCollapsed && (
                <div className="pl-3 space-y-0.5">
                  {projThreads.length === 0 ? (
                    isSelectedProj ? (
                      <div
                        className="px-2.5 py-1.5 text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        暂无对话
                      </div>
                    ) : null
                  ) : (
                    projThreads.map((t) => {
                      const active = t.id === activeThreadId;
                      const isRunning = Boolean(t.activeRunId) || activeRunThreadIds.has(t.id);
                      const confirming = confirmDeleteId === t.id;
                      return (
                        <div
                          key={t.id}
                          onClick={() => onSelectThread(t.id)}
                          className="group/item flex items-center gap-2.5 lg:gap-2 rounded-xl px-3 lg:px-2.5 py-2.5 lg:py-1.5 transition-colors cursor-pointer"
                          style={{
                            backgroundColor: active ? "var(--bg-surface)" : "transparent",
                            border: active
                              ? "1px solid var(--border-subtle)"
                              : "1px solid transparent",
                          }}
                        >
                          <div className="shrink-0 relative">
                            <EngineIcon engine={t.engine as EngineId} className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
                            {isRunning && (
                              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              {t.pinned && <Pin className="w-3 h-3 lg:w-2.5 lg:h-2.5 shrink-0 text-amber-400" />}
                              <span
                                className="text-[14px] lg:text-[12.5px] font-medium truncate"
                                style={{
                                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                                }}
                              >
                                {t.title}
                              </span>
                            </div>
                            {t.lastMessagePreview && (
                              <div
                                className="text-[12px] lg:text-[10.5px] truncate mt-0.5"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {t.lastMessagePreview}
                              </div>
                            )}
                          </div>

                          {/* Always reachable on mobile & active rows, hover reveal on desktop */}
                          <div
                            className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                              confirming || active
                                ? "opacity-100"
                                : "opacity-75 lg:opacity-0 lg:group-hover/item:opacity-100"
                            }`}
                          >
                            {!confirming && (
                              <button
                                type="button"
                                title={t.pinned ? "取消置顶" : "置顶"}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onTogglePin(t);
                                }}
                                className="p-1 rounded-md hover:bg-white/10 cursor-pointer"
                                style={{ color: t.pinned ? "#fbbf24" : "var(--text-muted)" }}
                              >
                                <Pin className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              title={confirming ? "再次点击确认删除" : "删除对话"}
                              onClick={(e) => requestDelete(e, t.id)}
                              className={`rounded-md cursor-pointer transition-colors ${
                                confirming
                                  ? "px-1.5 py-0.5 text-[10.5px] font-medium bg-red-500 text-white"
                                  : "p-1 hover:bg-red-500/15 hover:text-red-400"
                              }`}
                              style={confirming ? undefined : { color: "var(--text-muted)" }}
                            >
                              {confirming ? "确认删" : <Trash2 className="w-3 h-3" />}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Footer */}
      <div
        className="px-3 py-2.5 flex items-center justify-between gap-2"
        style={{ borderTop: "1px solid var(--border-subtle)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-500 to-emerald-500 text-white text-[12px] font-semibold flex items-center justify-center shrink-0 uppercase">
            {user.username.slice(0, 1)}
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium truncate">{user.username}</div>
            <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
              {user.role === "admin" ? "管理员 · 完整科研空间" : "访客 · 隔离目录"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenQuota}
            title="查看 AGY / Codex / Claude 剩余额度"
            className="sm:hidden p-2 rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Gauge className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={onOpenNotify}
            title="任务完成推送通知设置 (桌面 / iOS Bark)"
            className="p-2 lg:p-1.5 rounded-xl lg:rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Bell className="w-5 h-5 lg:w-4 lg:h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            title={darkMode ? "切换浅色模式" : "切换深色模式"}
            className="p-2 lg:p-1.5 rounded-xl lg:rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            {darkMode ? <Sun className="w-5 h-5 lg:w-4 lg:h-4" /> : <Moon className="w-5 h-5 lg:w-4 lg:h-4" />}
          </button>
          <button
            type="button"
            onClick={onLogout}
            title="退出登录"
            className="p-2 lg:p-1.5 rounded-xl lg:rounded-lg hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <LogOut className="w-5 h-5 lg:w-4 lg:h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
