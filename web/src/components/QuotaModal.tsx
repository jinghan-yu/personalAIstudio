import React from "react";
import { Gauge, RefreshCw, X } from "lucide-react";
import type { EngineId, EnginesMetaResponse } from "../types";
import { ENGINE_META, EngineIcon } from "./EngineBadge";

function formatReset(iso?: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function barColor(pct: number): string {
  if (pct >= 50) return "#10b981";
  if (pct >= 20) return "#f59e0b";
  return "#ef4444";
}

export function QuotaModal({
  meta,
  loading,
  onRefresh,
  onClose,
}: {
  meta: EnginesMetaResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const engines: EngineId[] = ["agy", "codex", "claude"];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[500px] max-h-[86dvh] flex flex-col rounded-2xl shadow-2xl overflow-hidden"
        style={{
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <Gauge className="w-4.5 h-4.5 text-blue-400" />
            <h3 className="text-[15.5px] font-semibold">AI 账号剩余额度</h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-45"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {engines.map((eng) => {
            const info = meta?.engines?.[eng];
            const ui = ENGINE_META[eng];
            const quota = info?.quota;

            return (
              <div
                key={eng}
                className="rounded-xl p-3.5 space-y-2.5"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <EngineIcon engine={eng} className="w-4 h-4" />
                    <span className="text-[13.5px] font-semibold">{ui.label}</span>
                    {quota?.plan && (
                      <span
                        className="rounded-md px-1.5 py-0.5 text-[10.5px] font-mono uppercase"
                        style={{
                          backgroundColor: ui.bgSoft,
                          color: ui.accent,
                        }}
                      >
                        {quota.plan}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {info?.models?.length ? `${info.models.length} 个可选模型` : ""}
                  </span>
                </div>

                {!quota ? (
                  <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                    加载中...
                  </div>
                ) : quota.buckets.length > 0 ? (
                  <div className="space-y-2.5">
                    {quota.buckets.map((b, i) => (
                      <div key={i} className="space-y-1">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="truncate">
                            <span className="font-medium">{b.label}</span>
                            {b.sublabel && (
                              <span style={{ color: "var(--text-muted)" }}> · {b.sublabel}</span>
                            )}
                          </span>
                          <span
                            className="font-mono font-semibold shrink-0 ml-2"
                            style={{ color: barColor(b.remainingPercent) }}
                          >
                            余 {b.remainingPercent}%
                          </span>
                        </div>
                        <div
                          className="h-2 rounded-full overflow-hidden"
                          style={{ backgroundColor: "rgba(148,163,184,0.18)" }}
                        >
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${Math.max(2, Math.min(100, b.remainingPercent))}%`,
                              backgroundColor: barColor(b.remainingPercent),
                            }}
                          />
                        </div>
                        {b.resetAt && (
                          <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                            重置时间：{formatReset(b.resetAt)}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    className={`text-[12px] rounded-lg px-2.5 py-1.5 ${
                      quota.status === "unauthenticated"
                        ? "bg-amber-500/10 text-amber-400 border border-amber-500/25"
                        : ""
                    }`}
                    style={quota.status === "unauthenticated" ? undefined : { color: "var(--text-secondary)" }}
                  >
                    {quota.note || "暂无额度信息"}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {meta?.fetchedAt && (
          <div
            className="px-5 py-2.5 text-[11px] flex items-center justify-between shrink-0"
            style={{
              borderTop: "1px solid var(--border-subtle)",
              color: "var(--text-muted)",
            }}
          >
            <span>数据来自宿主机本地 CLI 实时状态</span>
            <span>更新于 {formatReset(meta.fetchedAt)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
