import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Folder,
  FolderGit2,
  Loader2,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { ProjectInfo } from "../types";

export interface WorkspaceActionModalProps {
  mode: "rename" | "delete";
  project: ProjectInfo;
  threadCount: number;
  initialDeleteFolder?: boolean;
  onRename: (payload: {
    projectPath: string;
    name: string;
    renameFolder: boolean;
    folderName?: string;
  }) => Promise<void>;
  onDelete: (payload: {
    projectPath: string;
    deleteFolder: boolean;
    confirmName?: string;
  }) => Promise<void>;
  onClose: () => void;
}

const INVALID_FOLDER_CHARS_RE = /[\/\\\0$`"'&|;<>?*~\r\n\t]/;

function isValidDiskFolderName(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 80) return false;
  if (
    s === "." ||
    s === ".." ||
    s === ".git" ||
    s.startsWith(".") ||
    s.startsWith("-") ||
    s.includes("..") ||
    INVALID_FOLDER_CHARS_RE.test(s)
  ) {
    return false;
  }
  return true;
}

export function WorkspaceActionModal({
  mode,
  project,
  threadCount,
  initialDeleteFolder = false,
  onRename,
  onDelete,
  onClose,
}: WorkspaceActionModalProps) {
  const diskFolderName =
    project.folderName || project.path.split("/").filter(Boolean).pop() || project.name;

  // Rename state
  const [displayName, setDisplayName] = useState(project.name);
  const [renameFolder, setRenameFolder] = useState(false);
  const [folderName, setFolderName] = useState(diskFolderName);
  const [folderNameEdited, setFolderNameEdited] = useState(false);

  // Delete state
  const alreadyHidden = Boolean(project.hidden);
  const [deleteFolder, setDeleteFolder] = useState(alreadyHidden ? true : initialDeleteFolder);
  const [confirmInput, setConfirmInput] = useState("");

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const handleDisplayNameChange = (val: string) => {
    setDisplayName(val);
    if (!folderNameEdited && renameFolder && isValidDiskFolderName(val)) {
      setFolderName(val.trim());
    }
  };

  const handleToggleRenameFolder = (next: boolean) => {
    setRenameFolder(next);
    setErr(null);
    if (next && !folderNameEdited) {
      const trimmed = displayName.trim();
      setFolderName(isValidDiskFolderName(trimmed) ? trimmed : diskFolderName);
    }
  };

  const handleSubmitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = displayName.trim();
    if (!cleanName) {
      setErr("请输入工作区名称");
      return;
    }
    if (cleanName.includes("/") || cleanName.includes("\\")) {
      setErr("工作区名称不能包含路径分隔符 / 或 \\");
      return;
    }
    const cleanFolder = folderName.trim();
    if (renameFolder && !isValidDiskFolderName(cleanFolder)) {
      setErr("磁盘文件夹名称不能以点或短横线开头，且不能包含路径分隔符或特殊 Shell 字符");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onRename({
        projectPath: project.path,
        name: cleanName,
        renameFolder: !project.isRoot && renameFolder,
        folderName: !project.isRoot && renameFolder ? cleanFolder : undefined,
      });
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "重命名失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deleteFolder && confirmInput.trim() !== diskFolderName) {
      setErr(`请输入准确的文件夹名「${diskFolderName}」以确认永久删除`);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onDelete({
        projectPath: project.path,
        deleteFolder,
        confirmName: deleteFolder ? confirmInput.trim() : undefined,
      });
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "删除失败");
    } finally {
      setBusy(false);
    }
  };

  const previewNewPath = `${project.root.replace(/\/+$/, "")}/${folderName.trim() || diskFolderName}`;
  const canConfirmDelete = !deleteFolder || confirmInput.trim() === diskFolderName;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="w-full max-w-[460px] rounded-2xl p-5 shadow-2xl space-y-4"
        style={{
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-strong)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {mode === "rename" ? (
              <Pencil className="w-4 h-4 text-blue-400 shrink-0" />
            ) : (
              <Trash2 className="w-4 h-4 text-red-400 shrink-0" />
            )}
            <h3 className="text-[15px] font-semibold truncate">
              {mode === "rename" ? "重命名工作区" : "删除工作区"}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-white/10 cursor-pointer shrink-0 disabled:opacity-40"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Workspace identity card */}
        <div
          className="rounded-xl px-3 py-2.5 flex items-start gap-2.5"
          style={{
            backgroundColor: "var(--bg-surface-2)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {project.isGit ? (
            <FolderGit2 className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          ) : (
            <Folder className="w-4 h-4 opacity-75 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[13px] font-semibold truncate">{project.name}</span>
              {project.isGit && (
                <span className="rounded px-1.5 py-0.2 text-[10px] font-medium bg-blue-500/15 text-blue-400">
                  Git 仓库
                </span>
              )}
              {mode === "delete" && (
                <span
                  className="rounded px-1.5 py-0.2 text-[10px] font-mono"
                  style={{ backgroundColor: "var(--bg-surface)", color: "var(--text-muted)" }}
                >
                  {threadCount} 个对话
                </span>
              )}
            </div>
            <div
              className="text-[11px] font-mono break-all"
              style={{ color: "var(--text-muted)" }}
            >
              {project.path}
            </div>
          </div>
        </div>

        {mode === "rename" ? (
          <form onSubmit={handleSubmitRename} className="space-y-3.5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  className="block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  工作区名称
                </label>
                {project.hasAlias && displayName !== diskFolderName && (
                  <button
                    type="button"
                    onClick={() => {
                      setDisplayName(diskFolderName);
                      if (!folderNameEdited) setFolderName(diskFolderName);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>恢复原名 ({diskFolderName})</span>
                  </button>
                )}
              </div>
              <input
                type="text"
                autoFocus
                maxLength={80}
                value={displayName}
                onChange={(e) => handleDisplayNameChange(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                placeholder="输入新的工作区名称..."
                className="w-full rounded-xl px-3 py-2 text-[13.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-strong)",
                  color: "var(--text-primary)",
                }}
              />
            </div>

            {!project.isRoot ? (
              <div className="space-y-2">
                <label
                  className="flex items-start gap-2.5 rounded-xl p-2.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: !renameFolder ? "rgba(59, 130, 246, 0.1)" : "var(--bg-surface-2)",
                    border: !renameFolder
                      ? "1px solid rgba(59, 130, 246, 0.45)"
                      : "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="radio"
                    name="renameMode"
                    checked={!renameFolder}
                    onChange={() => handleToggleRenameFolder(false)}
                    className="mt-0.5 accent-blue-500"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium">仅修改显示名称（推荐）</div>
                    <div className="text-[11px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                      不改变磁盘文件夹路径，支持任意中英文，不影响虚拟环境、脚本路径和 CLI 会话续接。
                    </div>
                  </div>
                </label>

                <label
                  className="flex items-start gap-2.5 rounded-xl p-2.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: renameFolder ? "rgba(245, 158, 11, 0.1)" : "var(--bg-surface-2)",
                    border: renameFolder
                      ? "1px solid rgba(245, 158, 11, 0.45)"
                      : "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="radio"
                    name="renameMode"
                    checked={renameFolder}
                    onChange={() => handleToggleRenameFolder(true)}
                    className="mt-0.5 accent-amber-500"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium">同时重命名磁盘文件夹</div>
                    <div className="text-[11px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                      实际修改服务器上的文件夹名称，并自动迁移关联对话与定时巡检路径。
                    </div>
                  </div>
                </label>

                {renameFolder && (
                  <div
                    className="rounded-xl p-3 space-y-2"
                    style={{
                      backgroundColor: "var(--bg-surface-2)",
                      border: "1px solid rgba(245, 158, 11, 0.3)",
                    }}
                  >
                    <label
                      className="block text-[11.5px] font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      新磁盘文件夹名
                    </label>
                    <input
                      type="text"
                      maxLength={80}
                      value={folderName}
                      onChange={(e) => {
                        setFolderNameEdited(true);
                        setFolderName(e.target.value);
                      }}
                      placeholder="例如 paper-2026"
                      className="w-full rounded-lg px-2.5 py-1.5 text-[12.5px] font-mono outline-none"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-strong)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <div
                      className="text-[10.5px] font-mono break-all"
                      style={{ color: "var(--text-muted)" }}
                    >
                      新路径：{previewNewPath}
                    </div>
                    <div className="text-[11px] text-amber-400/90 leading-relaxed">
                      注意：若目录内含 Python 虚拟环境、硬编码路径脚本或 Claude/Codex 历史会话，改动磁盘路径可能使其失效。
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                根目录工作区仅支持修改显示名称，不会修改磁盘目录路径。
              </p>
            )}

            {err && (
              <div className="rounded-xl px-3 py-2 text-[12px] bg-red-500/15 border border-red-500/35 text-red-300">
                {err}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="rounded-xl px-3.5 py-2 text-[13px] font-medium hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-secondary)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || !displayName.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>保存</span>
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSubmitDelete} className="space-y-3.5">
            <div className="space-y-2">
              {!alreadyHidden && (
                <label
                  className="flex items-start gap-2.5 rounded-xl p-3 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: !deleteFolder ? "rgba(59, 130, 246, 0.1)" : "var(--bg-surface-2)",
                    border: !deleteFolder
                      ? "1px solid rgba(59, 130, 246, 0.45)"
                      : "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="radio"
                    name="deleteMode"
                    checked={!deleteFolder}
                    onChange={() => {
                      setDeleteFolder(false);
                      setErr(null);
                    }}
                    className="mt-0.5 accent-blue-500"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium">仅删除工作区（不删除磁盘文件夹）</div>
                    <div className="text-[11.5px] mt-0.5 leading-relaxed" style={{ color: "var(--text-muted)" }}>
                      移除该工作区及其在 Research Studio 中的 {threadCount} 个对话记录与关联巡检；
                      <span style={{ color: "var(--text-secondary)" }}>磁盘上的文件夹和文件完全保留</span>，之后可随时恢复。
                    </div>
                  </div>
                </label>
              )}

              <label
                className="flex items-start gap-2.5 rounded-xl p-3 cursor-pointer transition-colors"
                style={{
                  backgroundColor: deleteFolder ? "rgba(239, 68, 68, 0.12)" : "var(--bg-surface-2)",
                  border: deleteFolder
                    ? "1px solid rgba(239, 68, 68, 0.5)"
                    : "1px solid var(--border-subtle)",
                }}
              >
                <input
                  type="radio"
                  name="deleteMode"
                  checked={deleteFolder}
                  onChange={() => {
                    setDeleteFolder(true);
                    setErr(null);
                  }}
                  className="mt-0.5 accent-red-500"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-red-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>删除工作区并彻底删除磁盘文件夹</span>
                  </div>
                  <div className="text-[11.5px] mt-0.5 leading-relaxed" style={{ color: "var(--text-muted)" }}>
                    除移除对话记录与巡检外，还会<span className="text-red-400 font-medium">永久删除</span>服务器上的整个目录及其中全部文件，无法撤销！
                  </div>
                </div>
              </label>
            </div>

            {deleteFolder && (
              <div
                className="rounded-xl p-3 space-y-2"
                style={{
                  backgroundColor: "rgba(239, 68, 68, 0.08)",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                }}
              >
                <label className="block text-[11.5px] leading-relaxed text-red-300">
                  请输入文件夹原名 <code className="px-1.5 py-0.5 rounded bg-red-500/20 font-mono text-red-200">{diskFolderName}</code> 以确认永久删除：
                </label>
                <input
                  type="text"
                  autoFocus
                  value={confirmInput}
                  onChange={(e) => setConfirmInput(e.target.value)}
                  placeholder={diskFolderName}
                  className="w-full rounded-lg px-2.5 py-1.5 text-[13px] font-mono outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid rgba(239, 68, 68, 0.45)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
            )}

            {err && (
              <div className="rounded-xl px-3 py-2 text-[12px] bg-red-500/15 border border-red-500/35 text-red-300">
                {err}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="rounded-xl px-3.5 py-2 text-[13px] font-medium hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-secondary)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || !canConfirmDelete}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-medium text-white transition-colors cursor-pointer disabled:opacity-45 ${
                  deleteFolder
                    ? "bg-red-600 hover:bg-red-500"
                    : "bg-amber-600 hover:bg-amber-500"
                }`}
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{deleteFolder ? "永久删除文件夹" : "移除工作区（保留文件夹）"}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
