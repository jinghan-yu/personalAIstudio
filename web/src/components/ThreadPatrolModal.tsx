import React, { useState } from "react";
import { Clock, Loader2, Play, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { EngineId, ScheduleTask, Thread } from "../types";

const INTERVALS = [
  { value: 15, label: "每 15 分钟" },
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每 1 小时" },
  { value: 120, label: "每 2 小时" },
  { value: 360, label: "每 6 小时" },
  { value: 720, label: "每 12 小时" },
];

export function ThreadPatrolModal({
  thread,
  selectedEngine,
  selectedModel,
  existing,
  onChanged,
  onClose,
}: {
  thread: Thread;
  selectedEngine: EngineId;
  selectedModel: string;
  existing: ScheduleTask | null;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const [intervalMinutes, setIntervalMinutes] = useState(existing?.intervalMinutes || 30);
  const [prompt, setPrompt] = useState(
    existing?.prompt ||
      "检查刚才讨论的 H100 任务最新进度、Slurm 队列与关键日志，如有新结果或异常请简洁汇报并给出下一步建议。"
  );
  const [enabled, setEnabled] = useState(existing ? existing.enabled : true);
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setSaving(true);
    setErr(null);
    try {
      if (existing) {
        await api.updateSchedule(existing.id, {
          intervalMinutes,
          prompt: prompt.trim(),
          enabled,
          engine: selectedEngine,
          model: selectedModel || undefined,
        });
      } else {
        await api.createSchedule({
          name: `${thread.title.slice(0, 24)} · 巡检`,
          kind: "ai",
          projectPath: thread.projectPath,
          threadId: thread.id,
          intervalMinutes,
          notifyMode: "always",
          engine: selectedEngine,
          model: selectedModel || undefined,
          prompt: prompt.trim(),
        });
      }
      await onChanged();
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const triggerNow = async () => {
    if (!existing) return;
    setRunningNow(true);
    setErr(null);
    try {
      await api.runScheduleNow(existing.id);
      await onChanged();
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "触发失败");
    } finally {
      setRunningNow(false);
    }
  };

  const remove = async () => {
    if (!existing) return;
    await api.deleteSchedule(existing.id);
    await onChanged();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-2xl p-5 shadow-2xl space-y-4"
        style={{
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-emerald-400" />
            <h3 className="text-[15px] font-semibold">本对话自动定时巡检</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          开启后，后台服务会按设定间隔自动唤醒当前对话并接着上下文汇报进展（不卡住当前回合，完成后自动推送到手机与网页）。
        </p>

        <form onSubmit={save} className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
                巡检频率
              </label>
              <select
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                className="w-full rounded-xl px-3 py-2 text-[13px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {INTERVALS.map((i) => (
                  <option key={i.value} value={i.value}>
                    {i.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
                状态
              </label>
              <button
                type="button"
                onClick={() => setEnabled((v) => !v)}
                className={`w-full rounded-xl px-3 py-2 text-[13px] font-medium cursor-pointer transition-colors ${
                  enabled
                    ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/35"
                    : "bg-slate-500/15 text-slate-400 border border-slate-500/25"
                }`}
              >
                {enabled ? "已开启自动唤醒" : "已暂停"}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
              每次唤醒时让 AI 检查什么
            </label>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="w-full rounded-xl px-3 py-2 text-[13px] leading-relaxed outline-none resize-none"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {err && (
            <div className="rounded-xl px-3 py-2 text-[12px] bg-red-500/10 border border-red-500/25 text-red-400">
              {err}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <div>
              {existing && (
                <button
                  type="button"
                  onClick={remove}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-2 text-[12px] text-red-400 hover:bg-red-500/15 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>关闭删除</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {existing && (
                <button
                  type="button"
                  disabled={runningNow}
                  onClick={triggerNow}
                  className="inline-flex items-center gap-1 rounded-xl px-3 py-2 text-[12.5px] font-medium hover:bg-white/10 disabled:opacity-45 cursor-pointer"
                  style={{
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {runningNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>立即汇报</span>
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl px-4 py-2 text-[12.5px] font-medium bg-blue-600 hover:bg-blue-500 text-white cursor-pointer disabled:opacity-45"
              >
                {saving ? "保存中..." : existing ? "保存修改" : "开启定时巡检"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
