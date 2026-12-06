import React, { useEffect, useState } from "react";
import {
  Bell,
  BellOff,
  BellRing,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Send,
  Smartphone,
  X,
} from "lucide-react";
import { api } from "../api";
import type { UserPrefs } from "../types";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

interface PushDevice {
  id: string;
  deviceLabel: string;
  endpoint: string;
  createdAt: string;
  lastUsedAt?: string;
}

export function NotifyModal({ onClose }: { onClose: () => void }) {
  const [prefs, setPrefs] = useState<UserPrefs>({ barkUrl: "", notifyOnDone: true });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingBark, setTestingBark] = useState(false);
  const [showBark, setShowBark] = useState(false);

  // Native Web Push state
  const [vapidKey, setVapidKey] = useState<string>("");
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [thisEndpoint, setThisEndpoint] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [testingPush, setTestingPush] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const isIOS =
    typeof navigator !== "undefined" &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
  const isStandalone =
    typeof window !== "undefined" &&
    (window.matchMedia?.("(display-mode: standalone)")?.matches ||
      Boolean((navigator as any).standalone));
  const pushApiSupported =
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;

  const refreshPushState = async () => {
    try {
      const status = await api.pushStatus();
      setVapidKey(status.publicKey);
      setDevices(status.devices);
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration("/");
        const sub = await reg?.pushManager?.getSubscription();
        setThisEndpoint(sub?.endpoint || null);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    Promise.all([
      api
        .getPrefs()
        .then((res) => {
          setPrefs(res.prefs);
          if (res.prefs.barkUrl) setShowBark(true);
        })
        .catch(() => {}),
      refreshPushState(),
    ]).finally(() => setLoading(false));
  }, []);

  const isThisDeviceSubscribed = Boolean(
    thisEndpoint && devices.some((d) => d.endpoint === thisEndpoint)
  );

  const enableNativePush = async () => {
    setMsg(null);
    if (!pushApiSupported) {
      setMsg({
        ok: false,
        text: isIOS && !isStandalone
          ? "请先点击 Safari 底部「分享」→「添加到主屏幕」，再从桌面打开 Research Studio 开启推送。"
          : "当前浏览器环境不支持 Web Push 推送。",
      });
      return;
    }

    setPushBusy(true);
    try {
      // Must be triggered directly inside user click gesture for iOS Safari!
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setMsg({
          ok: false,
          text:
            permission === "denied"
              ? "通知权限被拒绝，请在系统设置 → 通知 → Research 中重新允许通知。"
              : "未授予通知权限，请重试并点击「允许」。",
        });
        return;
      }

      let pubKey = vapidKey;
      if (!pubKey) {
        const st = await api.pushStatus();
        pubKey = st.publicKey;
        setVapidKey(pubKey);
      }

      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(pubKey),
        });
      }

      await api.pushSubscribe(sub.toJSON());
      await refreshPushState();
      setMsg({
        ok: true,
        text: "本机原生推送已开启！现在点下方「测试推送」验证锁屏/后台弹窗效果。",
      });
    } catch (err) {
      setMsg({
        ok: false,
        text: err instanceof Error ? `开启失败：${err.message}` : "开启推送失败",
      });
    } finally {
      setPushBusy(false);
    }
  };

  const disableNativePush = async () => {
    setPushBusy(true);
    setMsg(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      const ep = sub?.endpoint || thisEndpoint || undefined;
      if (sub) {
        await sub.unsubscribe().catch(() => {});
      }
      await api.pushUnsubscribe(ep);
      setThisEndpoint(null);
      await refreshPushState();
      setMsg({ ok: true, text: "已关闭本机推送订阅" });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "取消订阅失败" });
    } finally {
      setPushBusy(false);
    }
  };

  const sendTestNativePush = async () => {
    setTestingPush(true);
    setMsg(null);
    try {
      const res = await api.pushTest();
      setMsg({
        ok: true,
        text: `已向 ${res.sent} 台已订阅设备发送测试通知，请留意顶部或锁屏弹窗！`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "测试推送失败" });
    } finally {
      setTestingPush(false);
    }
  };

  const savePrefs = async (next: UserPrefs) => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await api.updatePrefs(next);
      setPrefs(res.prefs);
      setMsg({ ok: true, text: "通知设置已保存" });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "保存失败" });
    } finally {
      setSaving(false);
    }
  };

  const sendTestBark = async () => {
    setTestingBark(true);
    setMsg(null);
    try {
      await api.updatePrefs(prefs);
      await api.testPush();
      setMsg({ ok: true, text: "Bark 测试推送已发出！" });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Bark 测试失败" });
    } finally {
      setTestingBark(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[440px] max-h-[88vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-safe shadow-2xl space-y-4"
        style={{
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-strong)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bell className="w-5 h-5 text-blue-400" />
            <h3 className="text-[16px] font-semibold">消息推送与提醒</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 -mr-1 rounded-xl hover:bg-white/10 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loading ? (
          <div className="py-8 flex justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
          </div>
        ) : (
          <div className="space-y-4">
            {/* Primary Card: Native iOS PWA & Desktop Web Push (Zero extra app!) */}
            <div
              className="rounded-2xl p-4 space-y-3"
              style={{
                backgroundColor: isThisDeviceSubscribed
                  ? "rgba(16, 185, 129, 0.08)"
                  : "var(--bg-surface-2)",
                border: isThisDeviceSubscribed
                  ? "1px solid rgba(16, 185, 129, 0.3)"
                  : "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      isThisDeviceSubscribed
                        ? "bg-emerald-500/20 text-emerald-400"
                        : "bg-blue-500/15 text-blue-400"
                    }`}
                  >
                    <Smartphone className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold flex items-center gap-1.5">
                      <span>本机原生推送（无需装其他 App）</span>
                    </div>
                    <div className="text-[12px] mt-0.5 leading-relaxed" style={{ color: "var(--text-muted)" }}>
                      锁屏或关闭 App 后，个人助理日程、定时巡检和任务完成都会直接弹出系统消息。
                    </div>
                  </div>
                </div>
                {isThisDeviceSubscribed && (
                  <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium bg-emerald-500/20 text-emerald-400 shrink-0">
                    <Check className="w-3 h-3" /> 已开启
                  </span>
                )}
              </div>

              {isIOS && !isStandalone && (
                <div
                  className="rounded-xl p-3 text-[12.5px] leading-relaxed"
                  style={{
                    backgroundColor: "rgba(245, 158, 11, 0.1)",
                    border: "1px solid rgba(245, 158, 11, 0.28)",
                    color: "#fbbf24",
                  }}
                >
                  <strong>iPhone 启用步骤：</strong>点 Safari 底部 <strong>分享按钮 →「添加到主屏幕」</strong>，再从手机桌面打开 <strong>Research</strong> 图标，回到这里点下方按钮即可开启锁屏推送（iOS 16.4+ 原生支持）。
                </div>
              )}

              {devices.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {devices.map((d) => (
                    <span
                      key={d.id}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      <span>{d.deviceLabel}</span>
                      {d.endpoint === thisEndpoint && (
                        <span className="text-[10.5px] text-blue-400">(本机)</span>
                      )}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex items-center flex-wrap gap-2 pt-0.5">
                {!isThisDeviceSubscribed ? (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={enableNativePush}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px] font-medium bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white transition-all cursor-pointer disabled:opacity-50"
                  >
                    {pushBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <BellRing className="w-4 h-4" />
                    )}
                    <span>{pushBusy ? "正在开启..." : "一键开启本机推送"}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={testingPush}
                      onClick={sendTestNativePush}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-[13.5px] font-medium bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white transition-all cursor-pointer disabled:opacity-50"
                    >
                      {testingPush ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>{testingPush ? "发送中..." : "发测试通知到本机"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={disableNativePush}
                      className="inline-flex items-center gap-1 rounded-xl px-3 py-2.5 text-[13px] hover:bg-red-500/15 hover:text-red-400 transition-colors cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <BellOff className="w-4 h-4" />
                      <span>关闭</span>
                    </button>
                  </>
                )}

                {!isThisDeviceSubscribed && devices.length > 0 && (
                  <button
                    type="button"
                    disabled={testingPush}
                    onClick={sendTestNativePush}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2.5 text-[13px] font-medium hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>测试已绑定设备</span>
                  </button>
                )}
              </div>
            </div>

            {/* Notify on AI Run Done Toggle */}
            <label
              className="flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-[13.5px] cursor-pointer select-none"
              style={{
                backgroundColor: "var(--bg-surface-2)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div>
                <div className="font-medium">AI 任务完成 / 报错时自动推送</div>
                <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                  个人助理日程提醒和定时巡检默认始终推送
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.notifyOnDone !== false}
                onChange={(e) => {
                  const next = { ...prefs, notifyOnDone: e.target.checked };
                  setPrefs(next);
                  void savePrefs(next);
                }}
                className="w-4 h-4 accent-blue-500 cursor-pointer shrink-0"
              />
            </label>

            {msg && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-[12.5px] leading-relaxed ${
                  msg.ok
                    ? "bg-emerald-500/12 border border-emerald-500/30 text-emerald-400"
                    : "bg-red-500/12 border border-red-500/30 text-red-400"
                }`}
              >
                {msg.text}
              </div>
            )}

            {/* Optional Advanced Section: Bark */}
            <div
              className="rounded-xl overflow-hidden"
              style={{ border: "1px solid var(--border-subtle)" }}
            >
              <button
                type="button"
                onClick={() => setShowBark((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12.5px] cursor-pointer hover:bg-white/5"
                style={{ color: "var(--text-muted)" }}
              >
                <span>备用通道：Bark 推送（可选，不需要可忽略）</span>
                {showBark ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>

              {showBark && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void savePrefs(prefs);
                  }}
                  className="px-3.5 pb-3.5 pt-1 space-y-2.5"
                >
                  <input
                    type="url"
                    value={prefs.barkUrl || ""}
                    onChange={(e) => setPrefs((p) => ({ ...p, barkUrl: e.target.value }))}
                    placeholder="https://api.day.app/你的Key/"
                    className="w-full rounded-xl px-3 py-2 text-[13px] font-mono outline-none"
                    style={{
                      backgroundColor: "var(--bg-surface-2)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={testingBark || !prefs.barkUrl}
                      onClick={sendTestBark}
                      className="rounded-xl px-3 py-1.5 text-[12px] hover:bg-white/10 disabled:opacity-40 cursor-pointer"
                      style={{ border: "1px solid var(--border-subtle)" }}
                    >
                      {testingBark ? "发送中..." : "测试 Bark"}
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="rounded-xl px-3.5 py-1.5 text-[12px] font-medium bg-blue-600 text-white cursor-pointer disabled:opacity-45"
                    >
                      {saving ? "保存中..." : "保存"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
