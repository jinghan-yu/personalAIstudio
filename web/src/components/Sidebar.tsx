import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderPlus,
  Gauge,
  LogOut,
  Moon,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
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
  prefsSyncTick?: number;
  onToggleTheme: () => void;
  onSelectProject: (projectPath: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onRenameProject: (project: ProjectInfo) => void;
  onDeleteProject: (project: ProjectInfo, initialDeleteFolder?: boolean) => void;
  onRestoreProject: (project: ProjectInfo) => void;
  onSelectThread: (threadId: string) => void;
  onNewThread: (projectPath?: string) => void;
  onOpenAssistantChat: () => void;
  onOpenAssistantPanel: () => void;
  onOpenQuota: () => void;
  onTogglePin: (thread: ThreadSummary) => void;
  onRenameThread: (threadId: string, nextTitle: string) => Promise<void>;
  onDeleteThread: (threadId: string) => void;
  onOpenNotify: () => void;
  onLogout: () => void;
  onCloseMobile?: () => void;
}

export const Sidebar = React.memo(function Sidebar({
  user,
  health,
  projects,
  selectedProjectPath,
  threads,
  activeThreadId,
  activeRunThreadIds,
  assistantPendingCount,
  darkMode,
  prefsSyncTick = 0,
  onToggleTheme,
  onSelectProject,
  onCreateProject,
  onRenameProject,
  onDeleteProject,
  onRestoreProject,
  onSelectThread,
  onNewThread,
  onOpenAssistantChat,
  onOpenAssistantPanel,
  onOpenQuota,
  onTogglePin,
  onRenameThread,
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
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingThreadTitle, setEditingThreadTitle] = useState("");
  const [savingThreadRename, setSavingThreadRename] = useState(false);
  const [showOtherProjects, setShowOtherProjects] = useState(false);
  const [showRemovedProjects, setShowRemovedProjects] = useState(false);
  const pendingFollowNameRef = useRef<string | null>(null);

  const followStorageKey = `rs_followed_projects_${user.username}`;
  const [followedPaths, setFollowedPaths] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(followStorageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });

  // Sync followed projects across devices from server prefs
  useEffect(() => {
    let alive = true;
    api
      .getPrefs()
      .then((res) => {
        if (!alive) return;
        const remote = res.prefs?.followedProjects;
        if (Array.isArray(remote)) {
          setFollowedPaths(remote);
          try {
            localStorage.setItem(followStorageKey, JSON.stringify(remote));
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {
        // fallback to localStorage silently
      });
    return () => {
      alive = false;
    };
  }, [followStorageKey, prefsSyncTick]);

  const followedSet = useMemo(() => new Set(followedPaths), [followedPaths]);

  const persistFollowed = (next: string[]) => {
    setFollowedPaths(next);
    try {
      localStorage.setItem(followStorageKey, JSON.stringify(next));
    } catch {
      // ignore
    }
    void api.updatePrefs({ followedProjects: next }).catch(() => {
      // ignore if backend does not support followedProjects yet
    });
  };

  const toggleFollowProject = (e: React.MouseEvent, projPath: string) => {
    e.stopPropagation();
    const exists = followedSet.has(projPath);
    const next = exists
      ? followedPaths.filter((p) => p !== projPath)
      : [...followedPaths, projPath];
    persistFollowed(next);
  };

  // Auto-follow a project folder newly created from the sidebar
  useEffect(() => {
    const targetName = pendingFollowNameRef.current;
    if (!targetName) return;
    const matched = projects.find((p) => p.name === targetName || p.folderName === targetName);
    if (matched) {
      pendingFollowNameRef.current = null;
      if (!followedSet.has(matched.path)) {
        persistFollowed([...followedPaths, matched.path]);
      }
    }
  }, [projects, followedSet, followedPaths]);

  // Count total (unfiltered) threads per project so we know which projects have conversations
  const totalThreadsByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of threads) {
      map.set(t.projectPath, (map.get(t.projectPath) || 0) + 1);
    }
    return map;
  }, [threads]);

  // Detect duplicate project folder names across multiple roots (e.g. workspace/demo vs friend_workspace/demo)
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of projects) {
      if (p.isRoot) continue;
      counts.set(p.name, (counts.get(p.name) || 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, v] of counts.entries()) {
      if (v > 1) dups.add(k);
    }
    return dups;
  }, [projects]);

  const rootLabelOf = (proj: ProjectInfo) => proj.root.split("/").filter(Boolean).pop() || "";

  // Order starred projects first, then non-root project folders, then roots
  const orderedProjects = useMemo(() => {
    return [...projects].sort((a, b) => {
      const aStar = followedSet.has(a.path);
      const bStar = followedSet.has(b.path);
      if (aStar !== bStar) return aStar ? -1 : 1;
      if (a.isRoot !== b.isRoot) return a.isRoot ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }, [projects, followedSet]);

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

  // Visible projects: only active (non-hidden) projects with conversations OR explicitly followed (or matching active search)
  const { visibleProjects, hiddenProjects, removedProjects } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const removed: ProjectInfo[] = [];
    const activeOrdered: ProjectInfo[] = [];
    for (const proj of orderedProjects) {
      if (proj.hidden) removed.push(proj);
      else activeOrdered.push(proj);
    }

    if (q) {
      const matched = activeOrdered.filter((proj) => {
        const hasMatchedThreads = (threadsByProject.get(proj.path)?.length || 0) > 0;
        const nameMatch =
          proj.name.toLowerCase().includes(q) ||
          (proj.folderName || "").toLowerCase().includes(q) ||
          proj.path.toLowerCase().includes(q);
        return hasMatchedThreads || nameMatch;
      });
      return {
        visibleProjects: matched,
        hiddenProjects: [] as ProjectInfo[],
        removedProjects: [] as ProjectInfo[],
      };
    }
    const visible: ProjectInfo[] = [];
    const hidden: ProjectInfo[] = [];
    for (const proj of activeOrdered) {
      const hasThreads = (totalThreadsByProject.get(proj.path) || 0) > 0;
      const isFollowed = followedSet.has(proj.path);
      if (hasThreads || isFollowed) visible.push(proj);
      else hidden.push(proj);
    }
    return { visibleProjects: visible, hiddenProjects: hidden, removedProjects: removed };
  }, [orderedProjects, threadsByProject, totalThreadsByProject, followedSet, search]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newProjName.trim();
    if (!name) return;
    setProjErr(null);
    pendingFollowNameRef.current = name;
    try {
      await onCreateProject(name);
      setNewProjName("");
      setCreatingProj(false);
    } catch (err) {
      pendingFollowNameRef.current = null;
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
      setEditingThreadId(null);
      setConfirmDeleteId(threadId);
    }
  };

  const startRenameThread = (e: React.MouseEvent, t: ThreadSummary) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
    setEditingThreadId(t.id);
    setEditingThreadTitle(t.title);
  };

  const commitRenameThread = async (t: ThreadSummary) => {
    const next = editingThreadTitle.trim();
    if (!next || next === t.title) {
      setEditingThreadId(null);
      return;
    }
    setSavingThreadRename(true);
    try {
      await onRenameThread(t.id, next);
      setEditingThreadId(null);
    } finally {
      setSavingThreadRename(false);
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
        {visibleProjects.length === 0 && (
          <div className="px-3 py-4 text-center text-[12px] space-y-1" style={{ color: "var(--text-muted)" }}>
            <div>{search.trim() ? "没有匹配的项目或对话" : "暂无有对话或已关注的项目"}</div>
            {!search.trim() && hiddenProjects.length > 0 && (
              <div className="text-[11px]">点上方「+ 新对话」或在下方关注常用项目</div>
            )}
          </div>
        )}

        {visibleProjects.map((proj) => {
          const projThreads = threadsByProject.get(proj.path) || [];
          const isSelectedProj = proj.path === selectedProjectPath;
          const isCollapsed = Boolean(collapsedProjects[proj.path]) && !search.trim();
          const isFollowed = followedSet.has(proj.path);
          const showRootTag = !proj.isRoot && duplicateNames.has(proj.name);

          return (
            <div key={proj.path} className="space-y-0.5">
              {/* Project Group Header */}
              <div
                className="group flex items-center gap-1 rounded-xl lg:rounded-lg px-2 lg:px-1.5 py-2 lg:py-1.5 transition-colors"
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
                  title={proj.hasAlias ? `${proj.name} (${proj.path})` : proj.path}
                  className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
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
                  {showRootTag && (
                    <span
                      className="text-[10px] rounded px-1 py-0.2 truncate max-w-[64px] shrink-0"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        color: "var(--text-muted)",
                      }}
                    >
                      {rootLabelOf(proj)}
                    </span>
                  )}
                  {projThreads.length > 0 && (
                    <span className="text-[11.5px] lg:text-[10.5px] font-mono shrink-0" style={{ color: "var(--text-muted)" }}>
                      {projThreads.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  title={isFollowed ? "取消关注项目" : "关注项目（无对话也常驻列表）"}
                  onClick={(e) => toggleFollowProject(e, proj.path)}
                  className={`p-1.5 lg:p-1 rounded-lg lg:rounded-md hover:bg-white/10 transition-all cursor-pointer shrink-0 ${
                    isFollowed ? "opacity-100" : "opacity-60 lg:opacity-0 lg:group-hover:opacity-100"
                  }`}
                  style={{ color: isFollowed ? "#f59e0b" : "var(--text-muted)" }}
                >
                  <Star className={`w-3.5 h-3.5 ${isFollowed ? "fill-amber-400 text-amber-400" : ""}`} />
                </button>

                <button
                  type="button"
                  title={`重命名工作区 ${proj.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRenameProject(proj);
                  }}
                  className="p-1.5 lg:p-1 rounded-lg lg:rounded-md hover:bg-white/10 transition-all cursor-pointer shrink-0 opacity-60 lg:opacity-0 lg:group-hover:opacity-100"
                  style={{ color: "var(--text-muted)" }}
                >
                  <Pencil className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                </button>

                {!proj.isRoot && (
                  <button
                    type="button"
                    title={`删除工作区 ${proj.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteProject(proj, false);
                    }}
                    className="p-1.5 lg:p-1 rounded-lg lg:rounded-md hover:bg-red-500/15 hover:text-red-400 transition-all cursor-pointer shrink-0 opacity-60 lg:opacity-0 lg:group-hover:opacity-100"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                  </button>
                )}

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
                      const editing = editingThreadId === t.id;
                      return (
                        <div
                          key={t.id}
                          onClick={() => {
                            if (!editing) onSelectThread(t.id);
                          }}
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

                          {editing ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void commitRenameThread(t);
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-1 min-w-0 flex-1"
                            >
                              <input
                                type="text"
                                autoFocus
                                maxLength={160}
                                disabled={savingThreadRename}
                                value={editingThreadTitle}
                                onChange={(e) => setEditingThreadTitle(e.target.value)}
                                onFocus={(e) => e.currentTarget.select()}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingThreadId(null);
                                  }
                                }}
                                className="min-w-0 flex-1 rounded-md px-2 py-0.5 text-[13px] lg:text-[12px] outline-none"
                                style={{
                                  backgroundColor: "var(--bg-surface-2)",
                                  border: "1px solid var(--border-strong)",
                                  color: "var(--text-primary)",
                                }}
                              />
                              <button
                                type="submit"
                                disabled={savingThreadRename || !editingThreadTitle.trim()}
                                title="保存名称"
                                className="p-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer shrink-0 disabled:opacity-45"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={savingThreadRename}
                                onClick={() => setEditingThreadId(null)}
                                title="取消"
                                className="p-1 rounded-md hover:bg-white/10 cursor-pointer shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </form>
                          ) : (
                            <>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1">
                                  {t.pinned && <Pin className="w-3 h-3 lg:w-2.5 lg:h-2.5 shrink-0 text-amber-400" />}
                                  <span
                                    onDoubleClick={(e) => startRenameThread(e, t)}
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
                                  <>
                                    <button
                                      type="button"
                                      title="重命名对话"
                                      onClick={(e) => startRenameThread(e, t)}
                                      className="p-1 rounded-md hover:bg-white/10 cursor-pointer"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </button>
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
                                  </>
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
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Collapsible bucket for empty / unfollowed workspace folders */}
        {!search.trim() && hiddenProjects.length > 0 && (
          <div className="pt-2 mt-2" style={{ borderTop: "1px dashed var(--border-subtle)" }}>
            <button
              type="button"
              onClick={() => setShowOtherProjects((v) => !v)}
              className="w-full flex items-center justify-between gap-2 rounded-xl lg:rounded-lg px-2.5 py-2 lg:py-1.5 text-[12.5px] lg:text-[11.5px] hover:bg-white/6 transition-colors cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                {showOtherProjects ? (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>其他未关注项目</span>
              </span>
              <span className="font-mono text-[11px] shrink-0">{hiddenProjects.length}</span>
            </button>

            {showOtherProjects && (
              <div className="mt-1 space-y-0.5 pl-1">
                {hiddenProjects.map((proj) => {
                  const showRootTag = !proj.isRoot && (duplicateNames.has(proj.name) || user.roots.length > 1);
                  return (
                    <div
                      key={proj.path}
                      className="flex items-center gap-1 rounded-xl lg:rounded-lg px-2 py-1.5 hover:bg-white/6 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectProject(proj.path)}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {proj.isGit ? (
                          <FolderGit2 className="w-3.5 h-3.5 shrink-0 text-blue-400/75" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 shrink-0 opacity-60" />
                        )}
                        <span
                          className="text-[13px] lg:text-[12px] truncate"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {proj.isRoot ? `${proj.name} (根目录)` : proj.name}
                        </span>
                        {showRootTag && (
                          <span
                            className="text-[10px] rounded px-1 py-0.2 truncate max-w-[70px] shrink-0"
                            style={{
                              backgroundColor: "var(--bg-surface-2)",
                              color: "var(--text-muted)",
                            }}
                          >
                            {rootLabelOf(proj)}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        title="关注此项目（显示到左侧主列表）"
                        onClick={(e) => toggleFollowProject(e, proj.path)}
                        className="p-1.5 lg:p-1 rounded-lg hover:bg-amber-500/15 hover:text-amber-400 transition-colors cursor-pointer shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <Star className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        title={`重命名工作区 ${proj.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRenameProject(proj);
                        }}
                        className="p-1.5 lg:p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <Pencil className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                      </button>

                      {!proj.isRoot && (
                        <button
                          type="button"
                          title={`删除工作区 ${proj.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteProject(proj, false);
                          }}
                          className="p-1.5 lg:p-1 rounded-lg hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer shrink-0"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <Trash2 className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                        </button>
                      )}

                      <button
                        type="button"
                        title={`在 ${proj.name} 中新建对话`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onNewThread(proj.path);
                        }}
                        className="p-1.5 lg:p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Quiet collapsible list for removed workspaces whose disk folders were kept */}
        {!search.trim() && removedProjects.length > 0 && (
          <div className="pt-1.5 mt-1.5" style={{ borderTop: "1px dashed var(--border-subtle)" }}>
            <button
              type="button"
              onClick={() => setShowRemovedProjects((v) => !v)}
              className="w-full flex items-center justify-between gap-2 rounded-xl lg:rounded-lg px-2.5 py-1.5 text-[12px] lg:text-[11px] hover:bg-white/6 transition-colors cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                {showRemovedProjects ? (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>已移除工作区（保留文件夹）</span>
              </span>
              <span className="font-mono text-[10.5px] shrink-0">{removedProjects.length}</span>
            </button>

            {showRemovedProjects && (
              <div className="mt-1 space-y-0.5 pl-1">
                {removedProjects.map((proj) => (
                  <div
                    key={proj.path}
                    className="flex items-center gap-1 rounded-xl lg:rounded-lg px-2 py-1.5 hover:bg-white/6 transition-colors"
                  >
                    <div
                      title={proj.path}
                      className="flex items-center gap-1.5 min-w-0 flex-1 opacity-65"
                    >
                      <Folder className="w-3.5 h-3.5 shrink-0" />
                      <span className="text-[12.5px] lg:text-[11.5px] truncate">
                        {proj.folderName || proj.name}
                      </span>
                    </div>
                    <button
                      type="button"
                      title="恢复此工作区到侧边栏"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRestoreProject(proj);
                      }}
                      className="p-1.5 lg:p-1 rounded-lg hover:bg-blue-500/15 hover:text-blue-400 transition-colors cursor-pointer shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <RotateCcw className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                    </button>
                    <button
                      type="button"
                      title="永久删除磁盘文件夹"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteProject(proj, true);
                      }}
                      className="p-1.5 lg:p-1 rounded-lg hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Trash2 className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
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
});
