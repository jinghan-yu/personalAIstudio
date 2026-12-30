import React, { useEffect, useState } from "react";
import { Check, Clock, Gauge, Menu, PanelLeft, PanelRight, Pencil, Sparkles, Trash2, X } from "lucide-react";
import type { EngineId, EnginesMetaResponse, HealthInfo, ScheduleTask } from "../types";
import { ENGINE_META, EngineIcon } from "./EngineBadge";

interface TopBarProps {
  projectName: string;
  activeThreadId?: string | null;
  threadTitle: string;
  selectedEngine: EngineId;
  health: HealthInfo | null;
  enginesMeta: EnginesMetaResponse | null;
  inspectorOpen: boolean;
  changedCount: number;
  activeRunCount: number;
  assistantPendingCount: number;
  canDeleteThread: boolean;
  threadPatrol: ScheduleTask | null;
  onSelectEngine: (engine: EngineId) => void;
  onOpenQuota: () => void;
  onOpenThreadPatrol: () => void;
  onOpenAssistantPanel: () => void;
  onRenameActiveThread?: (nextTitle: string) => Promise<void>;
  onDeleteActiveThread: () => void;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
}

const ENGINES: EngineId[] = ["agy", "codex", "claude"];

export function TopBar({
  projectName,
  activeThreadId,
  threadTitle,
  selectedEngine,
  health,
  enginesMeta,
  inspectorOpen,
  changedCount,
  activeRunCount,
  assistantPendingCount,
  canDeleteThread,
  threadPatrol,
  onSelectEngine,
  onOpenQuota,
  onOpenThreadPatrol,
  onOpenAssistantPanel,
  onRenameActiveThread,
  onDeleteActiveThread,
  onToggleSidebar,
  onToggleInspector,
}: TopBarProps) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(threadTitle);
  const [savingTitle, setSavingTitle] = useState(false);

  useEffect(() => {
    setEditingTitle(false);
    setDraftTitle(threadTitle);
  }, [activeThreadId]);

  const startEditTitle = () => {
    if (!canDeleteThread || !onRenameActiveThread) return;
    setDraftTitle(threadTitle);
    setEditingTitle(true);
  };

  const commitTitle = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const next = draftTitle.trim();
    if (!next || next === threadTitle) {
      setEditingTitle(false);
      return;
    }
    if (!onRenameActiveThread) return;
    setSavingTitle(true);
    try {
      await onRenameActiveThread(next);
      setEditingTitle(false);
    } finally {
      setSavingTitle(false);
    }
  };
  const curQuota = enginesMeta?.engines?.[selectedEngine]?.quota;
  const primaryPct = curQuota?.buckets?.[0]?.remainingPercent;
  const quotaBadgeColor =
    typeof primaryPct === "number"
      ? primaryPct >= 50
        ? "#10b981"
        : primaryPct >= 20
          ? "#f59e0b"
          : "#ef4444"
      : curQuota?.status === "unauthenticated"
        ? "#f59e0b"
        : "var(--text-secondary)";
  return (
    <header
      className="shrink-0 pt-safe z-20 overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div className="h-[48px] sm:h-[52px] px-2 sm:px-4 flex items-center justify-between gap-2">
        {/* Left: Sidebar Toggle + Breadcrumb */}
        <div className="flex items-center gap-1 sm:gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={onToggleSidebar}
            title="侧边栏"
            className="w-9 h-9 sm:w-auto sm:h-auto sm:p-1.5 rounded-xl sm:rounded-lg flex items-center justify-center hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0"
            style={{ color: "var(--text-secondary)" }}
          >
            <Menu className="w-[22px] h-[22px] lg:hidden" />
            <PanelLeft className="w-4 h-4 hidden lg:block" />
          </button>

          <div className="min-w-0 flex items-center gap-1.5 text-[16px] sm:text-[13.5px]">
            <span
              className="hidden sm:inline-block font-medium truncate max-w-[140px] rounded-md px-1.5 py-0.5 text-[11.5px]"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                color: "var(--text-secondary)",
              }}
            >
              {projectName}
            </span>
            <span className="hidden sm:inline" style={{ color: "var(--text-muted)" }}>
              /
            </span>
            {editingTitle ? (
              <form
                onSubmit={commitTitle}
                className="flex items-center gap-1 min-w-0 flex-1 max-w-[320px]"
              >
                <input
                  type="text"
                  autoFocus
                  maxLength={160}
                  disabled={savingTitle}
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingTitle(false);
                    }
                  }}
                  className="min-w-0 flex-1 rounded-lg px-2 py-0.5 text-[14px] sm:text-[13px] font-medium outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-strong)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  disabled={savingTitle || !draftTitle.trim()}
                  title="保存对话名称"
                  className="p-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer shrink-0 disabled:opacity-45"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={savingTitle}
                  onClick={() => setEditingTitle(false)}
                  title="取消"
                  className="p-1 rounded-md hover:bg-white/10 cursor-pointer shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <div className="group/title min-w-0 flex items-center gap-1">
                <span
                  onDoubleClick={startEditTitle}
                  title={canDeleteThread && onRenameActiveThread ? "双击或点击右侧铅笔重命名对话" : undefined}
                  className="font-semibold truncate tracking-tight"
                >
                  {threadTitle}
                </span>
                {canDeleteThread && onRenameActiveThread && (
                  <button
                    type="button"
                    onClick={startEditTitle}
                    title="重命名当前对话"
                    className="p-1 rounded-md opacity-55 sm:opacity-0 sm:group-hover/title:opacity-100 hover:opacity-100 hover:bg-white/10 transition-all cursor-pointer shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Pencil className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Center: Engine Switcher Segmented Control (hide on narrower split layouts to avoid squeezing TopBar) */}
        <div
          className={`${
            inspectorOpen ? "hidden 2xl:flex" : "hidden xl:flex"
          } items-center p-1 rounded-xl gap-0.5 shrink-0`}
          style={{
            backgroundColor: "var(--bg-surface-2)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {ENGINES.map((eng) => {
            const meta = ENGINE_META[eng];
            const active = eng === selectedEngine;
            const available = health?.engines?.[eng] ?? true;
            return (
              <button
                key={eng}
                type="button"
                onClick={() => onSelectEngine(eng)}
                title={meta.subtitle}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--bg-surface)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  boxShadow: active ? "0 1px 3px rgba(0,0,0,0.18)" : "none",
                }}
              >
                <EngineIcon engine={eng} className="w-3.5 h-3.5" />
                <span>{meta.shortLabel}</span>
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    available ? "bg-emerald-400" : "bg-slate-500"
                  }`}
                />
              </button>
            );
          })}
        </div>

        {/* Right: Uniform iOS-style Action Icons */}
        <div className="flex items-center justify-end gap-0.5 sm:gap-1.5 shrink-0 sm:flex-1">
          <button
            type="button"
            onClick={onOpenAssistantPanel}
            title="个人事务助理（日程表 / 每日提醒）"
            className="relative w-9 h-9 sm:w-auto sm:h-auto sm:px-2 sm:py-1.5 rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1 text-[11.5px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0 sm:border"
            style={{
              backgroundColor:
                assistantPendingCount > 0 ? "rgba(245, 158, 11, 0.14)" : "transparent",
              borderColor:
                assistantPendingCount > 0 ? "rgba(245, 158, 11, 0.35)" : "var(--border-subtle)",
              color: assistantPendingCount > 0 ? "#fbbf24" : "var(--text-secondary)",
            }}
          >
            <Sparkles className="w-[20px] h-[20px] sm:w-3.5 sm:h-3.5" />
            <span className="hidden sm:inline">助理</span>
            {assistantPendingCount > 0 && (
              <>
                <span className="sm:hidden absolute top-1 right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-amber-500 text-[9.5px] font-bold text-black flex items-center justify-center leading-none">
                  {assistantPendingCount > 9 ? "9+" : assistantPendingCount}
                </span>
                <span className="hidden sm:inline font-mono text-[11px] font-semibold">
                  {assistantPendingCount}
                </span>
              </>
            )}
          </button>

          {canDeleteThread && (
            <button
              type="button"
              onClick={onOpenThreadPatrol}
              title="为当前对话开启/管理定时自动唤醒巡检"
              className="relative w-9 h-9 sm:w-auto sm:h-auto sm:px-2 sm:py-1.5 rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1 text-[11.5px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0 sm:border"
              style={{
                backgroundColor: threadPatrol?.enabled
                  ? "rgba(16, 185, 129, 0.14)"
                  : "transparent",
                borderColor: threadPatrol?.enabled
                  ? "rgba(16, 185, 129, 0.35)"
                  : "var(--border-subtle)",
                color: threadPatrol?.enabled ? "#10b981" : "var(--text-secondary)",
              }}
            >
              <Clock className="w-[20px] h-[20px] sm:w-3.5 sm:h-3.5" />
              {threadPatrol?.enabled && (
                <span className="sm:hidden absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              )}
              <span className="hidden sm:inline">
                {threadPatrol?.enabled ? `巡检 ${threadPatrol.intervalMinutes}m` : "巡检"}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenQuota}
            title="查看 AGY / Codex / Claude 剩余额度"
            className="relative w-9 h-9 sm:w-auto sm:h-auto sm:px-2 sm:py-1.5 rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1 text-[11.5px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0 sm:bg-[var(--bg-surface-2)] sm:border"
            style={{
              borderColor: "var(--border-subtle)",
              color: quotaBadgeColor,
            }}
          >
            <Gauge className="w-[20px] h-[20px] sm:w-3.5 sm:h-3.5" />
            <span className="hidden sm:inline font-mono">
              {typeof primaryPct === "number"
                ? `${primaryPct}%`
                : curQuota?.status === "unauthenticated"
                  ? "未登"
                  : "额度"}
            </span>
          </button>

          {canDeleteThread && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`确定要删除对话「${threadTitle}」吗？`)) {
                  onDeleteActiveThread();
                }
              }}
              title="删除当前对话"
              className="hidden sm:inline-flex p-1.5 rounded-lg hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleInspector}
            title="助理 / 巡检 / 文件 / 终端 / 任务"
            className="relative w-9 h-9 sm:w-auto sm:h-auto sm:px-2.5 sm:py-1.5 rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1.5 text-[12px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer sm:border"
            style={{
              backgroundColor: inspectorOpen ? "var(--bg-surface-2)" : "transparent",
              borderColor: "var(--border-subtle)",
              color: inspectorOpen ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            {activeRunCount > 0 && (
              <>
                <span className="sm:hidden absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-emerald-400">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  {activeRunCount}
                </span>
              </>
            )}
            {changedCount > 0 && (
              <span className="hidden sm:inline rounded-md px-1.5 py-0.2 text-[10.5px] bg-blue-500/15 text-blue-400 font-semibold">
                {changedCount}
              </span>
            )}
            <PanelRight className="w-[21px] h-[21px] sm:w-4 sm:h-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
