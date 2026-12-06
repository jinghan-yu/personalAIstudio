import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Request, Response } from "express";
import webpush from "web-push";
import { dataDir, vapidSubject } from "./config";
import { HttpError } from "./types";

interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface StoredPushSubscription {
  id: string;
  owner: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceLabel: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

const vapidFile = path.join(dataDir, "vapid.json");
const subsFile = path.join(dataDir, "push_subscriptions.json");

let vapidKeys: VapidKeys | null = null;
let subsCache: StoredPushSubscription[] | null = null;

function ensureVapid(): VapidKeys {
  if (vapidKeys) return vapidKeys;
  if (existsSync(vapidFile)) {
    try {
      const parsed = JSON.parse(readFileSync(vapidFile, "utf8")) as VapidKeys;
      if (parsed?.publicKey && parsed?.privateKey && parsed?.subject) {
        vapidKeys = parsed;
        webpush.setVapidDetails(parsed.subject, parsed.publicKey, parsed.privateKey);
        return parsed;
      }
    } catch {
      // regenerate if corrupt
    }
  }
  const generated = webpush.generateVAPIDKeys();
  const keys: VapidKeys = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject: vapidSubject,
  };
  const tmp = `${vapidFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(keys, null, 2), { mode: 0o600 });
  renameSync(tmp, vapidFile);
  vapidKeys = keys;
  webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  return keys;
}

function loadSubs(): StoredPushSubscription[] {
  if (subsCache) return subsCache;
  if (existsSync(subsFile)) {
    try {
      const parsed = JSON.parse(readFileSync(subsFile, "utf8"));
      if (Array.isArray(parsed)) {
        subsCache = parsed as StoredPushSubscription[];
        return subsCache;
      }
    } catch {
      // ignore
    }
  }
  subsCache = [];
  return subsCache;
}

function saveSubs(list: StoredPushSubscription[]) {
  subsCache = list;
  const tmp = `${subsFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  renameSync(tmp, subsFile);
}

function labelFromUserAgent(ua: string): string {
  if (/iPhone/i.test(ua)) return "iPhone PWA";
  if (/iPad/i.test(ua)) return "iPad PWA";
  if (/Macintosh|Mac OS/i.test(ua)) {
    if (/Chrome/i.test(ua) && !/Edg/i.test(ua)) return "macOS Chrome";
    if (/Safari/i.test(ua)) return "macOS Safari";
    return "macOS 浏览器";
  }
  if (/Android/i.test(ua)) return "Android 设备";
  if (/Windows/i.test(ua)) return "Windows 浏览器";
  return "网页设备";
}

export function hasWebPushSubscriptions(owner: string): boolean {
  return loadSubs().some((s) => s.owner === owner);
}

export async function sendWebPushToUser(
  owner: string,
  payload: WebPushPayload
): Promise<{ sent: number; failed: number; errors: string[] }> {
  ensureVapid();
  const all = loadSubs();
  const mine = all.filter((s) => s.owner === owner);
  if (mine.length === 0) return { sent: 0, failed: 0, errors: [] };

  const bodyJson = JSON.stringify({
    title: payload.title.slice(0, 120),
    body: payload.body.replace(/\s+/g, " ").trim().slice(0, 260),
    url: payload.url || "/",
    tag: payload.tag || "research-studio",
  });

  let sent = 0;
  let failed = 0;
  const errors: string[] = [];
  const deadEndpoints = new Set<string>();
  const nowIso = new Date().toISOString();

  await Promise.all(
    mine.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: sub.keys },
          bodyJson,
          { TTL: 3600, urgency: "high" }
        );
        sub.lastUsedAt = nowIso;
        sent += 1;
      } catch (err: any) {
        failed += 1;
        const status = err?.statusCode;
        if (status === 404 || status === 410) {
          deadEndpoints.add(sub.endpoint);
        }
        const msg = err?.body || err?.message || `HTTP ${status || "error"}`;
        errors.push(`${sub.deviceLabel}: ${String(msg).slice(0, 120)}`);
      }
    })
  );

  if (deadEndpoints.size > 0) {
    saveSubs(all.filter((s) => !deadEndpoints.has(s.endpoint)));
  } else if (sent > 0) {
    saveSubs(all);
  }

  return { sent, failed, errors };
}

// --- Express Handlers ---

export function getPushStatusHandler(req: Request, res: Response) {
  const keys = ensureVapid();
  const mine = loadSubs().filter((s) => s.owner === req.user.username);
  res.json({
    publicKey: keys.publicKey,
    count: mine.length,
    devices: mine.map((s) => ({
      id: s.id,
      deviceLabel: s.deviceLabel,
      endpoint: s.endpoint,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
    })),
  });
}

export function subscribePushHandler(req: Request, res: Response) {
  ensureVapid();
  const sub = req.body?.subscription ?? req.body;
  const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint.trim() : "";
  const p256dh = typeof sub?.keys?.p256dh === "string" ? sub.keys.p256dh.trim() : "";
  const auth = typeof sub?.keys?.auth === "string" ? sub.keys.auth.trim() : "";

  if (!endpoint || !p256dh || !auth) {
    throw new HttpError(400, "无效的推送订阅参数");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    throw new HttpError(400, "推送 endpoint 格式无效");
  }
  if (parsedUrl.protocol !== "https:") {
    throw new HttpError(400, "推送 endpoint 必须为 https");
  }

  const ua = String(req.get("user-agent") || "");
  const deviceLabel =
    typeof req.body?.deviceLabel === "string" && req.body.deviceLabel.trim()
      ? req.body.deviceLabel.trim().slice(0, 48)
      : labelFromUserAgent(ua);

  const all = loadSubs().filter((s) => s.endpoint !== endpoint);
  all.push({
    id: randomUUID().slice(0, 8),
    owner: req.user.username,
    endpoint,
    keys: { p256dh, auth },
    deviceLabel,
    createdAt: new Date().toISOString(),
  });
  saveSubs(all);

  const count = all.filter((s) => s.owner === req.user.username).length;
  res.json({ ok: true, count });
}

export function unsubscribePushHandler(req: Request, res: Response) {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
  const all = loadSubs();
  const next = endpoint
    ? all.filter((s) => !(s.owner === req.user.username && s.endpoint === endpoint))
    : all.filter((s) => s.owner !== req.user.username);
  saveSubs(next);
  const count = next.filter((s) => s.owner === req.user.username).length;
  res.json({ ok: true, count });
}

export async function testWebPushHandler(req: Request, res: Response) {
  const result = await sendWebPushToUser(req.user.username, {
    title: "Research Studio 原生推送测试",
    body: "已打通 iPhone / 桌面系统通知！个人助理提醒、定时巡检和 AI 任务完成都会直接弹窗通知你。",
    url: "/",
    tag: `test-${Date.now()}`,
  });
  if (result.sent === 0) {
    throw new HttpError(
      400,
      result.errors.length
        ? `推送失败：${result.errors.join("; ")}`
        : "当前账号还没有已订阅的推送设备，请先点击开启本机推送"
    );
  }
  res.json({ ok: true, ...result });
}
