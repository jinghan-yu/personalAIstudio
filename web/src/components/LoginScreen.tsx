import React, { useState } from "react";
import { Lock, ArrowRight, Server } from "lucide-react";
import { api } from "../api";
import type { HealthInfo, UserInfo } from "../types";
import { EngineIcon } from "./EngineBadge";

export function LoginScreen({
  health,
  onLoggedIn,
}: {
  health: HealthInfo | null;
  onLoggedIn: (user: UserInfo) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.login(username.trim(), password);
      onLoggedIn(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请检查账号密码");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="h-full w-full flex flex-col items-center justify-center p-5 pt-safe pb-safe relative overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Subtle radial glow */}
      <div
        className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[520px] h-[520px] rounded-full blur-3xl opacity-20"
        style={{
          background:
            "radial-gradient(circle, rgba(79,139,255,0.55) 0%, rgba(16,163,127,0.3) 45%, transparent 72%)",
        }}
      />

      <div
        className="w-full max-w-[380px] rounded-2xl p-7 shadow-2xl relative z-10 backdrop-blur-xl"
        style={{
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex flex-col items-center text-center mb-6">
          <div
            className="w-12 h-12 rounded-2xl flex items-center justify-center mb-3.5 shadow-inner"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              border: "1px solid var(--border-strong)",
            }}
          >
            <img src="/icon.svg" alt="Research Studio" className="w-9 h-9 rounded-xl" />
          </div>
          <h1 className="text-[20px] font-semibold tracking-tight">Research Studio</h1>
          <p className="text-[12.5px] mt-1" style={{ color: "var(--text-secondary)" }}>
            自托管 AI 科研与开发工作台
          </p>

          <div className="flex items-center gap-2 mt-3">
            {(["agy", "codex", "claude"] as const).map((eng) => {
              const ready = health?.engines?.[eng];
              return (
                <span
                  key={eng}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <EngineIcon engine={eng} className="w-3 h-3" />
                  <span className="uppercase">{eng}</span>
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      ready ? "bg-emerald-400" : "bg-slate-500"
                    }`}
                  />
                </span>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              className="block text-[12px] font-medium mb-1.5"
              style={{ color: "var(--text-secondary)" }}
            >
              用户名
            </label>
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="输入用户名"
              className="w-full rounded-xl px-3.5 py-2.5 text-[16px] sm:text-[14px] outline-none transition-all"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div>
            <label
              className="block text-[12px] font-medium mb-1.5"
              style={{ color: "var(--text-secondary)" }}
            >
              访问密码
            </label>
            <div className="relative">
              <Lock
                className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入访问密码"
                className="w-full rounded-xl pl-10 pr-3.5 py-2.5 text-[16px] sm:text-[14px] outline-none transition-all"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>

          {error && (
            <div className="rounded-xl px-3 py-2 text-[12.5px] bg-red-500/12 border border-red-500/30 text-red-400">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !password}
            className="w-full mt-1 inline-flex items-center justify-center gap-2 rounded-xl py-2.5 px-4 text-[14px] font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-45 transition-all cursor-pointer shadow-lg shadow-blue-600/20"
          >
            <span>{loading ? "正在连接..." : "进入工作台"}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div
          className="mt-5 pt-4 flex items-center justify-between text-[11.5px]"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            color: "var(--text-muted)",
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5 text-emerald-400" />
            <span>{health?.hostname || "Self-hosted"}</span>
          </span>
          <span>Self-hosted PWA</span>
        </div>
      </div>
    </div>
  );
}
