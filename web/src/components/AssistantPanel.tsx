import React, { useEffect, useMemo, useState } from "react";
import {
  Bell,
  CalendarDays,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  MessageSquareText,
  Moon,
  Plus,
  RefreshCw,
  Repeat,
  Settings2,
  Sparkles,
  Sun,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { groupAgyModels, pickAgyModelId, resolveAgySelection } from "../lib/modelGroups";
import type {
  AssistantCategory,
  AssistantItem,
  AssistantPriority,
  AssistantRecurrence,
  AssistantSnapshot,
  EngineId,
  EnginesMetaResponse,
} from "../types";
import { ENGINE_META, EngineIcon } from "./EngineBadge";

interface AssistantPanelProps {
  enginesMeta: EnginesMetaResponse | null;
  refreshTrigger?: number;
  onOpenAssistantChat: () => void;
  onOpenNotify?: () => void;
}

const CATEGORY_LABEL: Record<AssistantCategory, { label: string; color: string }> = {
  deadline: { label: "截稿/注册", color: "#f97316" },
  research: { label: "科研", color: "#3b82f6" },
  meeting: { label: "会议", color: "#a855f7" },
  personal: { label: "个人", color: "#10b981" },
  other: { label: "其他", color: "#94a3b8" },
};

const RECURRENCE_LABEL: Record<AssistantRecurrence, string> = {
  none: "单次",
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
};

function dayDiff(fromYmd: string, toYmd: string): number {
  const [y1, m1, d1] = fromYmd.split("-").map(Number);
  const [y2, m2, d2] = toYmd.split("-").map(Number);
  const a = Date.UTC(y1, m1 - 1, d1);
  const b = Date.UTC(y2, m2 - 1, d2);
  return Math.round((b - a) / 86_400_000);
}

function dueBadge(dueDate: string | undefined, today: string): { text: string; tone: "overdue" | "today" | "soon" | "normal" } | null {
  if (!dueDate) return null;
  const diff = dayDiff(today, dueDate);
  if (diff < 0) return { text: `逾期 ${Math.abs(diff)} 天`, tone: "overdue" };
  if (diff === 0) return { text: "今天", tone: "today" };
  if (diff === 1) return { text: "明天", tone: "soon" };
  if (diff <= 7) return { text: `${diff} 天后`, tone: "soon" };
  return { text: `${dueDate.slice(5)} (${diff}天后)`, tone: "normal" };
}

export function AssistantPanel({
  enginesMeta,
  refreshTrigger,
  onOpenAssistantChat,
  onOpenNotify,
}: AssistantPanelProps) {
  const [snap, setSnap] = useState<AssistantSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"active" | "done" | "all">("active");
  const [showSettings, setShowSettings] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [triggerBusy, setTriggerBusy] = useState(false);

  // Add item form state
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [remindBefore, setRemindBefore] = useState("1");
  const [category, setCategory] = useState<AssistantCategory>("deadline");
  const [priority, setPriority] = useState<AssistantPriority>("high");
  const [recurrence, setRecurrence] = useState<AssistantRecurrence>("none");
  const [notes, setNotes] = useState("");
  const [savingItem, setSavingItem] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getAssistant();
      setSnap(res);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshTrigger]);

  const cfg = snap?.state.config;
  const today = snap?.today || new Date().toISOString().slice(0, 10);
  const items = snap?.state.items || [];

  const counts = useMemo(() => {
    const active = items.filter((i) => i.status === "pending" || i.status === "in_progress");
    const overdue = active.filter((i) => i.dueDate && i.dueDate < today).length;
    const todayDue = active.filter((i) => i.dueDate === today).length;
    const done = items.filter((i) => i.status === "done").length;
    return { active: active.length, overdue, todayDue, done };
  }, [items, today]);

  const filteredItems = useMemo(() => {
    const list = items.filter((i) => {
      if (filter === "active") return i.status === "pending" || i.status === "in_progress";
      if (filter === "done") return i.status === "done";
      return true;
    });
    return [...list].sort((a, b) => {
      const aDone = a.status === "done" ? 1 : 0;
      const bDone = b.status === "done" ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      const aDate = a.dueDate || "9999-99-99";
      const bDate = b.dueDate || "9999-99-99";
      if (aDate !== bDate) return aDate.localeCompare(bDate);
      const prioOrder = { high: 0, medium: 1, low: 2 };
      return prioOrder[a.priority] - prioOrder[b.priority];
    });
  }, [items, filter]);

  const selectedEngine: EngineId = cfg?.engine || "agy";
  const engineModels = enginesMeta?.engines?.[selectedEngine]?.models || [];
  const agyGroups = useMemo(
    () => (selectedEngine === "agy" ? groupAgyModels(engineModels) : []),
    [selectedEngine, engineModels]
  );
  const agySel = useMemo(
    () => resolveAgySelection(agyGroups, cfg?.model || ""),
    [agyGroups, cfg?.model]
  );

  const patchConfig = async (patch: Record<string, unknown>) => {
    try {
      const res = await api.updateAssistantConfig(patch);
      setSnap((prev) => (prev ? { ...prev, state: res.state } : prev));
    } catch (err) {
      alert(err instanceof Error ? err.message : "保存失败");
    }
  };

  const toggleDone = async (item: AssistantItem) => {
    const nextStatus = item.status === "done" ? "pending" : "done";
    try {
      const res = await api.updateAssistantItem(item.id, { status: nextStatus });
      setSnap((prev) => (prev ? { ...prev, state: res.state } : prev));
    } catch (err) {
      alert(err instanceof Error ? err.message : "更新失败");
    }
  };

  const removeItem = async (id: string) => {
    try {
      const res = await api.deleteAssistantItem(id);
      setSnap((prev) => (prev ? { ...prev, state: res.state } : prev));
    } catch (err) {
      alert(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || savingItem) return;
    setSavingItem(true);
    try {
      const remindDays = dueDate && remindBefore !== "" ? Number(remindBefore) : undefined;
      const res = await api.createAssistantItem({
        title: title.trim(),
        dueDate: dueDate || undefined,
        dueTime: dueTime || undefined,
        remindBeforeDays: Number.isFinite(remindDays) ? remindDays : undefined,
        category,
        priority,
        recurrence,
        notes: notes.trim() || undefined,
      });
      setSnap((prev) => (prev ? { ...prev, state: res.state } : prev));
      setTitle("");
      setDueDate("");
      setDueTime("");
      setNotes("");
      setShowAddForm(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : "添加失败");
    } finally {
      setSavingItem(false);
    }
  };

  const handleTrigger = async (kind: "morning" | "evening") => {
    setTriggerBusy(true);
    try {
      await api.triggerAssistant(kind);
      onOpenAssistantChat();
    } catch (err) {
      alert(err instanceof Error ? err.message : "触发失败");
    } finally {
      setTriggerBusy(false);
    }
  };

  return (
    <div className="h-full w-full min-w-0 flex flex-col overflow-hidden">
      {/* Top Hero Card */}
      <div
        className="px-3 py-2.5 space-y-2.5 shrink-0 min-w-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div className="flex items-center justify-between gap-1.5 min-w-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[14px] font-semibold">
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="truncate">个人事务助理</span>
            </div>
            <div className="text-[11px] mt-0.5 truncate" style={{ color: "var(--text-muted)" }}>
              {today} {snap?.weekday || ""} · 共享表 & Skill
            </div>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {onOpenNotify && (
              <button
                type="button"
                onClick={onOpenNotify}
                title="开启本机推送通知（无需装其他 App）"
                className="p-1.5 rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <Bell className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={load}
              title="刷新事务表"
              className="p-1.5 rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              title="提醒时间与 AI 内核设置"
              className="p-1.5 rounded-xl transition-colors cursor-pointer"
              style={{
                backgroundColor: showSettings ? "var(--bg-surface-2)" : "transparent",
                color: showSettings ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              <Settings2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Summary Stats */}
        <div className="grid grid-cols-3 gap-1.5 min-w-0">
          <div
            className="rounded-xl px-1.5 py-2 text-center min-w-0"
            style={{
              backgroundColor: counts.overdue > 0 ? "rgba(239,68,68,0.12)" : "var(--bg-surface-2)",
              border: counts.overdue > 0 ? "1px solid rgba(239,68,68,0.28)" : "1px solid var(--border-subtle)",
            }}
          >
            <div className={`text-[16px] font-bold font-mono ${counts.overdue > 0 ? "text-red-400" : ""}`}>
              {counts.overdue}
            </div>
            <div className="text-[11px] truncate" style={{ color: "var(--text-muted)" }}>
              已逾期
            </div>
          </div>
          <div
            className="rounded-xl px-1.5 py-2 text-center min-w-0"
            style={{
              backgroundColor: counts.todayDue > 0 ? "rgba(59,130,246,0.12)" : "var(--bg-surface-2)",
              border: counts.todayDue > 0 ? "1px solid rgba(59,130,246,0.28)" : "1px solid var(--border-subtle)",
            }}
          >
            <div className={`text-[16px] font-bold font-mono ${counts.todayDue > 0 ? "text-blue-400" : ""}`}>
              {counts.todayDue}
            </div>
            <div className="text-[11px] truncate" style={{ color: "var(--text-muted)" }}>
              今日待办
            </div>
          </div>
          <div
            className="rounded-xl px-1.5 py-2 text-center min-w-0"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="text-[16px] font-bold font-mono">{counts.active}</div>
            <div className="text-[11px] truncate" style={{ color: "var(--text-muted)" }}>
              全部待办
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onOpenAssistantChat}
            className="flex-1 min-w-0 inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[12.5px] font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer"
          >
            <MessageSquareText className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">和助理对话</span>
          </button>
          <button
            type="button"
            onClick={() => handleTrigger("morning")}
            disabled={triggerBusy}
            title="立即让助理生成今日简报"
            className="inline-flex items-center gap-1 rounded-xl px-2.5 py-2 text-[12px] font-medium hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <Sun className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>今日简报</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            title="手动添加一条事务"
            className="inline-flex items-center justify-center rounded-xl p-2 hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            style={{
              backgroundColor: showAddForm ? "rgba(59,130,246,0.18)" : "var(--bg-surface-2)",
              border: "1px solid var(--border-subtle)",
              color: showAddForm ? "#60a5fa" : "var(--text-primary)",
            }}
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Compact Reminder Schedule Pill */}
        {cfg && (
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[12px] hover:bg-white/5 transition-colors cursor-pointer"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Bell className={`w-3.5 h-3.5 shrink-0 ${cfg.enabled ? "text-emerald-400" : "text-slate-500"}`} />
              <span className="truncate" style={{ color: "var(--text-secondary)" }}>
                每日 <strong className="font-mono">{cfg.morningTime}</strong> · 晚间追问{" "}
                <strong className="font-mono">{cfg.eveningCheckEnabled ? cfg.eveningTime : "关"}</strong>
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium shrink-0" style={{ color: "var(--text-muted)" }}>
              <EngineIcon engine={selectedEngine} className="w-3 h-3" />
              {ENGINE_META[selectedEngine].shortLabel}
            </span>
          </button>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-2.5 space-y-2.5">
        {/* Settings Drawer */}
        {showSettings && cfg && (
          <div
            className="rounded-2xl p-3.5 space-y-3 text-[13px]"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-strong)",
            }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">提醒时间 & AI 内核设置</span>
              <label className="inline-flex items-center gap-1.5 text-[12px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.enabled}
                  onChange={(e) => patchConfig({ enabled: e.target.checked })}
                />
                <span>开启自动提醒</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="flex items-center gap-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  <Sun className="w-3 h-3 text-amber-400" /> 每日提醒 (北京时间)
                </span>
                <input
                  type="time"
                  value={cfg.morningTime}
                  onChange={(e) => patchConfig({ morningTime: e.target.value })}
                  className="w-full rounded-xl px-2.5 py-1.5 text-[13px] font-mono outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </label>

              <label className="space-y-1">
                <span className="flex items-center gap-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  <Moon className="w-3 h-3 text-indigo-400" /> 晚间未完成追问
                </span>
                <input
                  type="time"
                  value={cfg.eveningTime}
                  disabled={!cfg.eveningCheckEnabled}
                  onChange={(e) => patchConfig({ eveningTime: e.target.value })}
                  className="w-full rounded-xl px-2.5 py-1.5 text-[13px] font-mono outline-none disabled:opacity-45"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </label>
            </div>

            <label className="flex items-center gap-2 text-[12px] cursor-pointer" style={{ color: "var(--text-secondary)" }}>
              <input
                type="checkbox"
                checked={cfg.eveningCheckEnabled}
                onChange={(e) => patchConfig({ eveningCheckEnabled: e.target.checked })}
              />
              <span>若今天有事务未标记完成，晚间自动再问一次</span>
            </label>

            {/* AI Kernel Picker */}
            <div className="space-y-1.5 pt-1" style={{ borderTop: "1px solid var(--border-subtle)" }}>
              <div className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                助理 AI 内核（共享同一张事务表与 Skill，随时自由切换）
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(["agy", "codex", "claude"] as EngineId[]).map((eng) => {
                  const active = eng === selectedEngine;
                  return (
                    <button
                      key={eng}
                      type="button"
                      onClick={() => {
                        const defModel = enginesMeta?.engines?.[eng]?.defaultModel || enginesMeta?.engines?.[eng]?.models?.[0]?.id;
                        patchConfig({ engine: eng, model: defModel || "" });
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] font-medium transition-colors cursor-pointer"
                      style={{
                        backgroundColor: active ? "var(--bg-surface)" : "transparent",
                        border: active ? "1px solid rgba(59,130,246,0.45)" : "1px solid var(--border-subtle)",
                        color: active ? "var(--text-primary)" : "var(--text-secondary)",
                      }}
                    >
                      <EngineIcon engine={eng} className="w-3.5 h-3.5" />
                      <span>{ENGINE_META[eng].shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              {selectedEngine === "agy" && agyGroups.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  <select
                    value={agySel.group?.baseId || ""}
                    onChange={(e) => {
                      const nextId = pickAgyModelId(agyGroups, e.target.value, agySel.tier?.level);
                      if (nextId) patchConfig({ model: nextId });
                    }}
                    className="flex-1 min-w-0 rounded-xl px-2.5 py-1.5 text-[12.5px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {agyGroups.map((g) => (
                      <option key={g.baseId} value={g.baseId}>
                        {g.baseLabel}
                      </option>
                    ))}
                  </select>
                  {agySel.group && agySel.group.tiers.length > 0 && (
                    <select
                      value={agySel.tier?.modelId || ""}
                      onChange={(e) => patchConfig({ model: e.target.value })}
                      className="rounded-xl px-2.5 py-1.5 text-[12.5px] font-mono outline-none"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {agySel.group.tiers.map((t) => (
                        <option key={t.modelId} value={t.modelId}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              ) : engineModels.length > 0 ? (
                <select
                  value={cfg.model || engineModels[0]?.id || ""}
                  onChange={(e) => patchConfig({ model: e.target.value })}
                  className="w-full rounded-xl px-2.5 py-1.5 text-[12.5px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {engineModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              提示：也可以直接发消息给助理，如“把每天提醒改到 8:30”、“15天后注册 ACL 提前一天提醒我”。
            </div>
          </div>
        )}

        {/* Quick Manual Add Form */}
        {showAddForm && (
          <form
            onSubmit={handleAddItem}
            className="rounded-2xl p-3.5 space-y-2.5 text-[13px]"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-strong)",
            }}
          >
            <div className="font-semibold">新增事务</div>
            <input
              type="text"
              autoFocus
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：注册 ACL 会议 / 提交 rebuttal"
              className="w-full rounded-xl px-3 py-2 text-[14px] outline-none"
              style={{
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>截止日期</span>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-xl px-2.5 py-1.5 text-[12.5px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>提前提醒（天）</span>
                <select
                  value={remindBefore}
                  onChange={(e) => setRemindBefore(e.target.value)}
                  className="w-full rounded-xl px-2.5 py-1.5 text-[12.5px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="">不单独提前</option>
                  <option value="0">当天提醒</option>
                  <option value="1">提前 1 天</option>
                  <option value="2">提前 2 天</option>
                  <option value="3">提前 3 天</option>
                  <option value="7">提前 7 天</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as AssistantCategory)}
                className="rounded-xl px-2 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="deadline">截稿/注册</option>
                <option value="research">科研</option>
                <option value="meeting">会议</option>
                <option value="personal">个人</option>
                <option value="other">其他</option>
              </select>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as AssistantPriority)}
                className="rounded-xl px-2 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="high">高优先级</option>
                <option value="medium">中优先级</option>
                <option value="low">低优先级</option>
              </select>
              <select
                value={recurrence}
                onChange={(e) => setRecurrence(e.target.value as AssistantRecurrence)}
                className="rounded-xl px-2 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="none">单次</option>
                <option value="daily">每天</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
              </select>
            </div>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="备注（可选）"
              className="w-full rounded-xl px-3 py-1.5 text-[12.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="rounded-xl px-3 py-1.5 text-[12.5px] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingItem || !title.trim()}
                className="inline-flex items-center gap-1 rounded-xl px-3.5 py-1.5 text-[12.5px] font-medium bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-40 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>保存事务</span>
              </button>
            </div>
          </form>
        )}

        {/* Filter Bar */}
        <div className="flex items-center gap-1.5">
          {([
            ["active", `待办 (${counts.active})`],
            ["done", `已完成 (${counts.done})`],
            ["all", `全部 (${items.length})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className="rounded-xl px-3 py-1.5 text-[12px] font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: filter === key ? "var(--bg-surface-2)" : "transparent",
                border: filter === key ? "1px solid var(--border-strong)" : "1px solid transparent",
                color: filter === key ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Task List */}
        {filteredItems.length === 0 ? (
          <div
            className="rounded-2xl p-6 text-center space-y-2"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px dashed var(--border-strong)",
            }}
          >
            <CalendarDays className="w-8 h-8 mx-auto opacity-45" />
            <div className="text-[13.5px] font-medium">
              {filter === "done" ? "暂无已完成记录" : "目前没有待办事务"}
            </div>
            <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
              点上方「和助理对话」，直接说“15天后需要注册ACL，提前一天提醒我”试试！
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredItems.map((item) => {
              const isDone = item.status === "done";
              const cat = CATEGORY_LABEL[item.category] || CATEGORY_LABEL.other;
              const badge = !isDone ? dueBadge(item.dueDate, today) : null;
              const nextRem = item.reminders.find((r) => !r.sent);
              return (
                <div
                  key={item.id}
                  className="rounded-2xl p-3 flex items-start gap-2.5 transition-colors"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border:
                      badge?.tone === "overdue"
                        ? "1px solid rgba(239,68,68,0.35)"
                        : badge?.tone === "today"
                          ? "1px solid rgba(59,130,246,0.35)"
                          : "1px solid var(--border-subtle)",
                    opacity: isDone ? 0.65 : 1,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => toggleDone(item)}
                    title={isDone ? "标记为未完成" : "标记为已完成"}
                    className="mt-0.5 p-1 -m-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                    ) : (
                      <Circle
                        className="w-5 h-5"
                        style={{
                          color:
                            item.priority === "high"
                              ? "#f97316"
                              : item.priority === "medium"
                                ? "#60a5fa"
                                : "var(--text-muted)",
                        }}
                      />
                    )}
                  </button>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div
                        className={`text-[13.5px] font-medium leading-snug break-words [overflow-wrap:anywhere] min-w-0 flex-1 ${
                          isDone ? "line-through" : ""
                        }`}
                      >
                        {item.title}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        title="删除"
                        className="p-1 rounded-lg hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center flex-wrap gap-1.5 text-[11px]">
                      <span
                        className="font-mono rounded-md px-1.5 py-0.5"
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {item.id}
                      </span>
                      <span
                        className="rounded-md px-1.5 py-0.5 font-medium"
                        style={{
                          backgroundColor: `${cat.color}1f`,
                          color: cat.color,
                        }}
                      >
                        {cat.label}
                      </span>
                      {badge && (
                        <span
                          className="rounded-md px-1.5 py-0.5 font-medium"
                          style={{
                            backgroundColor:
                              badge.tone === "overdue"
                                ? "rgba(239,68,68,0.18)"
                                : badge.tone === "today"
                                  ? "rgba(59,130,246,0.18)"
                                  : badge.tone === "soon"
                                    ? "rgba(245,158,11,0.16)"
                                    : "var(--bg-surface)",
                            color:
                              badge.tone === "overdue"
                                ? "#f87171"
                                : badge.tone === "today"
                                  ? "#60a5fa"
                                  : badge.tone === "soon"
                                    ? "#fbbf24"
                                    : "var(--text-secondary)",
                          }}
                        >
                          {badge.text}
                          {item.dueTime ? ` ${item.dueTime}` : ""}
                        </span>
                      )}
                      {item.recurrence !== "none" && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5"
                          style={{
                            backgroundColor: "var(--bg-surface)",
                            color: "var(--text-muted)",
                          }}
                        >
                          <Repeat className="w-3 h-3" />
                          {RECURRENCE_LABEL[item.recurrence]}
                        </span>
                      )}
                    </div>

                    {nextRem && !isDone && (
                      <div className="flex items-center gap-1 text-[11.5px] text-amber-400/90">
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>
                          提醒：{nextRem.at.slice(5, 16).replace("T", " ")}
                          {nextRem.label ? ` (${nextRem.label})` : ""}
                        </span>
                      </div>
                    )}

                    {item.notes && (
                      <div
                        className="text-[12px] leading-relaxed break-words [overflow-wrap:anywhere]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {item.notes}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
