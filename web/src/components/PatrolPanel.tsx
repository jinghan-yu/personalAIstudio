import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { EngineId, NotifyMode, ScheduleKind, ScheduleTask, UserRole } from "../types";

interface PatrolPanelProps {
  userRole: UserRole;
  projectPath: string;
  onJumpToThread: (threadId: string) => void;
}

const INTERVAL_OPTIONS = [
  { value: 15, label: "每 15 分钟" },
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每 1 小时" },
  { value: 120, label: "每 2 小时" },
  { value: 360, label: "每 6 小时" },
  { value: 720, label: "每 12 小时" },
  { value: 1440, label: "每天" },
];

function fmtTime(iso?: string): string {
  if (!iso) return "--";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "--";
  }
}

export function PatrolPanel({ userRole, projectPath, onJumpToThread }: PatrolPanelProps) {
  const [schedules, setSchedules] = useState<ScheduleTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // New patrol form state
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ScheduleKind>(userRole === "admin" ? "shell" : "ai");
  const [intervalMinutes, setIntervalMinutes] = useState(30);
  const [notifyMode, setNotifyMode] = useState<NotifyMode>("on_change");
  const [command, setCommand] = useState("nvidia-smi || df -h ~");
  const [engine, setEngine] = useState<EngineId>("agy");
  const [model, setModel] = useState("gemini-4-neon-medium");
  const [prompt, setPrompt] = useState(
    "检查当前项目正在运行或刚结束的实验任务与最新日志，用简洁清单汇报进展和异常。"
  );
  const [formErr, setFormErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listSchedules();
      setSchedules(res.schedules);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const addPreset = async (preset: "gpu" | "git" | "ai") => {
    setFormErr(null);
    try {
      if (preset === "gpu") {
        await api.createSchedule({
          name: "GPU & 磁盘状态巡检",
          kind: "shell",
          projectPath,
          intervalMinutes: 30,
          notifyMode: "on_change",
          command: "nvidia-smi 2>/dev/null || df -h ~",
        });
      } else if (preset === "git") {
        await api.createSchedule({
          name: "Git 工作区变更巡检",
          kind: "shell",
          projectPath,
          intervalMinutes: 60,
          notifyMode: "on_change",
          command: "git status -sb && git log -n 3 --oneline",
        });
      } else {
        const projName = projectPath.split("/").pop() || "workspace";
        await api.createSchedule({
          name: `${projName} AI 进展巡检`,
          kind: "ai",
          projectPath,
          intervalMinutes: 120,
          notifyMode: "always",
          engine: "agy",
          model: "gemini-4-neon-medium",
          prompt: `请快速巡检 ${projName} 项目的最新进展、运行任务与输出日志，总结已完成结果和需要关注的异常。`,
        });
      }
      await load();
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : "创建失败");
    }
  };

  const submitCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setFormErr(null);
    try {
      await api.createSchedule({
        name: name.trim(),
        kind,
        projectPath,
        intervalMinutes,
        notifyMode,
        command: kind === "shell" ? command : undefined,
        engine: kind === "ai" ? engine : undefined,
        model: kind === "ai" ? model : undefined,
        prompt: kind === "ai" ? prompt : undefined,
      });
      setName("");
      setCreating(false);
      await load();
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : "创建失败");
    }
  };

  const toggleEnabled = async (task: ScheduleTask) => {
    try {
      await api.updateSchedule(task.id, { enabled: !task.enabled });
      await load();
    } catch {
      // ignore
    }
  };

  const runNow = async (task: ScheduleTask) => {
    setRunningId(task.id);
    try {
      await api.runScheduleNow(task.id);
      setExpandedIds((prev) => ({ ...prev, [task.id]: true }));
      await load();
    } catch (err) {
      alert(err instanceof Error ? err.message : "执行失败");
    } finally {
      setRunningId(null);
    }
  };

  const removeTask = async (task: ScheduleTask) => {
    if (!window.confirm(`确定删除定时巡检「${task.name}」吗？`)) return;
    await api.deleteSchedule(task.id);
    await load();
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Top Action Bar & Presets */}
      <div
        className="p-2.5 space-y-2 shrink-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
            后台定时巡检（重启自启）
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={load}
              className="p-1 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
              title="刷新巡检状态"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                setCreating((v) => !v);
                setFormErr(null);
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建</span>
            </button>
          </div>
        </div>

        {/* One-Click Presets */}
        <div className="flex flex-wrap gap-1.5">
          {userRole === "admin" && (
            <>
              <button
                type="button"
                onClick={() => addPreset("gpu")}
                className="rounded-lg px-2 py-1 text-[11px] hover:bg-white/10 cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                + GPU/磁盘巡检 (0额度)
              </button>
              <button
                type="button"
                onClick={() => addPreset("git")}
                className="rounded-lg px-2 py-1 text-[11px] hover:bg-white/10 cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                + Git 变更巡检 (0额度)
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => addPreset("ai")}
            className="rounded-lg px-2 py-1 text-[11px] hover:bg-white/10 cursor-pointer"
            style={{
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            + 当前项目 AI 巡检
          </button>
        </div>

        {formErr && <div className="text-[11px] text-red-400">{formErr}</div>}

        {/* Custom Creation Form */}
        {creating && (
          <form
            onSubmit={submitCustom}
            className="rounded-xl p-2.5 space-y-2 text-[12px]"
            style={{
              backgroundColor: "var(--bg-surface)",
              border: "1px solid var(--border-strong)",
            }}
          >
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="巡检名称，如 AIWriting 夜间巡检"
              className="w-full rounded-lg px-2.5 py-1.5 outline-none"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />

            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ScheduleKind)}
                className="rounded-lg px-2 py-1.5 outline-none"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {userRole === "admin" && <option value="shell">Shell 巡检 (0额度)</option>}
                <option value="ai">AI 智能巡检</option>
              </select>

              <select
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                className="rounded-lg px-2 py-1.5 outline-none"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {INTERVAL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <select
              value={notifyMode}
              onChange={(e) => setNotifyMode(e.target.value as NotifyMode)}
              className="w-full rounded-lg px-2 py-1.5 outline-none"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="on_change">Bark 推送：仅状态变化/异常时推送（推荐）</option>
              <option value="always">Bark 推送：每次巡检都推送</option>
              <option value="never">不推送（仅保存记录）</option>
            </select>

            {kind === "shell" ? (
              <textarea
                rows={2}
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder='例如：ssh gpu-cluster "squeue -u $USER" 或 nvidia-smi'
                className="w-full rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] outline-none resize-none"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            ) : (
              <div className="space-y-1.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={engine}
                    onChange={(e) => {
                      const next = e.target.value as EngineId;
                      setEngine(next);
                      setModel(next === "agy" ? "gemini-4-neon-medium" : next === "codex" ? "gpt-6.2-sol" : "sonnet");
                    }}
                    className="rounded-lg px-2 py-1.5 outline-none"
                    style={{
                      backgroundColor: "var(--bg-surface-2)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="agy">AGY</option>
                    <option value="codex">Codex</option>
                    <option value="claude">Claude</option>
                  </select>
                  <input
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="模型 ID"
                    className="rounded-lg px-2 py-1.5 font-mono text-[11px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-surface-2)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <textarea
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="AI 巡检提示词..."
                  className="w-full rounded-lg px-2.5 py-1.5 text-[11.5px] outline-none resize-none"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
            )}

            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rounded-lg px-2.5 py-1 text-[11.5px] hover:bg-white/10 cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-lg px-3 py-1 text-[11.5px] font-medium bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
              >
                保存巡检
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Schedules List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        {schedules.length === 0 ? (
          <div className="p-6 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
            还没有定时巡检任务，点上方一键模板即可创建（配合左下角小铃铛配置 Bark 可直接推送到 iPhone）
          </div>
        ) : (
          schedules.map((task) => {
            const isBusy = runningId === task.id || task.lastStatus === "running";
            const expanded = Boolean(expandedIds[task.id]);
            const latest = task.history[0];
            return (
              <div
                key={task.id}
                className="rounded-xl p-3 space-y-2"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {task.kind === "shell" ? (
                        <Terminal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      )}
                      <span className="text-[12.5px] font-semibold truncate">{task.name}</span>
                    </div>
                    <div className="flex items-center flex-wrap gap-1.5 mt-1 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                      <span className="inline-flex items-center gap-0.5">
                        <Clock className="w-3 h-3" /> 每 {task.intervalMinutes} 分
                      </span>
                      <span>·</span>
                      <span>
                        {task.kind === "shell" ? "Shell 0额度" : `${(task.engine || "agy").toUpperCase()}`}
                      </span>
                      {task.enabled && task.nextRunAt && (
                        <>
                          <span>·</span>
                          <span>下次 {fmtTime(task.nextRunAt)}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Enable Toggle */}
                  <button
                    type="button"
                    onClick={() => toggleEnabled(task)}
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium cursor-pointer shrink-0 ${
                      task.enabled
                        ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                        : "bg-slate-500/15 text-slate-400 border border-slate-500/25"
                    }`}
                  >
                    {task.enabled ? "运行中" : "已暂停"}
                  </button>
                </div>

                {/* Action Row */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => runNow(task)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium bg-blue-600/15 text-blue-400 hover:bg-blue-600/25 disabled:opacity-45 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Play className="w-3 h-3" />
                      )}
                      <span>{isBusy ? "执行中" : "立即巡检"}</span>
                    </button>

                    {task.threadId && (
                      <button
                        type="button"
                        onClick={() => onJumpToThread(task.threadId!)}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] hover:bg-white/10 cursor-pointer"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>看汇报</span>
                      </button>
                    )}

                    {task.history.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
                        }
                        className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-[11px] hover:bg-white/10 cursor-pointer"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>记录 ({task.history.length})</span>
                        {expanded ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => removeTask(task)}
                    title="删除巡检"
                    className="p-1 rounded-md hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Latest Summary Line */}
                {latest && !expanded && (
                  <div
                    className="text-[11px] font-mono truncate rounded-lg px-2 py-1"
                    style={{
                      backgroundColor: "var(--bg-surface-2)",
                      color: latest.status === "error" ? "#f87171" : "var(--text-secondary)",
                    }}
                  >
                    {fmtTime(latest.at)} · {latest.summary}
                  </div>
                )}

                {/* Expanded History Logs */}
                {expanded && task.history.length > 0 && (
                  <div className="space-y-2 pt-1 max-h-[280px] overflow-y-auto">
                    {task.history.slice(0, 6).map((rec, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg overflow-hidden border"
                        style={{
                          backgroundColor: "var(--code-bg)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div
                          className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono"
                          style={{
                            borderBottom: "1px solid rgba(255,255,255,0.08)",
                            color: "#94a3b8",
                          }}
                        >
                          <span className="inline-flex items-center gap-1">
                            {rec.status === "ok" ? (
                              <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <XCircle className="w-3 h-3 text-red-400" />
                            )}
                            <span>{fmtTime(rec.at)}</span>
                          </span>
                          {rec.changed && (
                            <span className="text-amber-400">状态变化</span>
                          )}
                        </div>
                        <pre className="m-0 p-2 text-[10.5px] leading-relaxed font-mono whitespace-pre-wrap break-all text-slate-200 max-h-[180px] overflow-y-auto">
                          {rec.output}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
