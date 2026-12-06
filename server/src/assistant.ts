import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Request, Response } from "express";
import { accounts, dataDir, publicBaseUrl } from "./config";
import { getUserPrefs } from "./extras";
import { getActive, startRun } from "./runners";
import { listThreads, saveThread } from "./store";
import { EngineId, HttpError, isEngine, Thread, UserInfo } from "./types";
import { sendWebPushToUser } from "./webpush";

export type AssistantCategory = "research" | "deadline" | "meeting" | "personal" | "other";
export type AssistantPriority = "high" | "medium" | "low";
export type AssistantStatus = "pending" | "in_progress" | "done" | "cancelled";
export type AssistantRecurrence = "none" | "daily" | "weekly" | "monthly";

export interface AssistantReminder {
  id: string;
  at: string; // ISO datetime with timezone or UTC
  label?: string;
  sent?: boolean;
  sentAt?: string;
}

export interface AssistantItem {
  id: string; // T001, T002...
  title: string;
  notes?: string;
  category: AssistantCategory;
  priority: AssistantPriority;
  status: AssistantStatus;
  dueDate?: string; // YYYY-MM-DD in config.timezone
  dueTime?: string; // HH:mm
  reminders: AssistantReminder[];
  recurrence: AssistantRecurrence;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface AssistantConfig {
  enabled: boolean;
  timezone: string;
  morningTime: string; // HH:mm
  eveningTime: string; // HH:mm
  eveningCheckEnabled: boolean;
  engine: EngineId;
  model?: string;
  effort?: string;
  threadId?: string;
  lastMorningDate?: string;
  lastEveningDate?: string;
}

export interface AssistantState {
  config: AssistantConfig;
  nextSeq: number;
  items: AssistantItem[];
  updatedAt: string;
}

const assistantDir = path.join(dataDir, "assistant");
mkdirSync(assistantDir, { recursive: true, mode: 0o700 });

const stateCache = new Map<string, AssistantState>();
const triggeringUsers = new Set<string>();
let assistantTicker: NodeJS.Timeout | undefined;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VALID_CATEGORIES = new Set<AssistantCategory>(["research", "deadline", "meeting", "personal", "other"]);
const VALID_PRIORITIES = new Set<AssistantPriority>(["high", "medium", "low"]);
const VALID_STATUSES = new Set<AssistantStatus>(["pending", "in_progress", "done", "cancelled"]);
const VALID_RECURRENCES = new Set<AssistantRecurrence>(["none", "daily", "weekly", "monthly"]);

export function nowPartsInTimezone(tz = "Asia/Shanghai"): {
  date: string;
  time: string;
  weekday: string;
  isoOffset: string;
} {
  const now = new Date();
  let safeTz = tz;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: safeTz }).format(now);
  } catch {
    safeTz = "Asia/Shanghai";
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const time = `${hour}:${get("minute")}`;
  const weekday = new Intl.DateTimeFormat("zh-CN", { timeZone: safeTz, weekday: "short" }).format(now);
  const tzOffsetStr = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    timeZoneName: "shortOffset",
  })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value || "GMT+8";
  // Convert "GMT+8" or "GMT+08:00" or "GMT-7" into "+08:00"
  let isoOffset = "+08:00";
  const m = tzOffsetStr.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
  if (m) {
    isoOffset = `${m[1]}${m[2].padStart(2, "0")}:${(m[3] || "00").padStart(2, "0")}`;
  } else if (tzOffsetStr === "GMT" || tzOffsetStr === "UTC") {
    isoOffset = "+00:00";
  }
  return { date, time, weekday, isoOffset };
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function addMonthsYmd(ymd: string, months: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}

function stateFile(username: string): string {
  const safe = username.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(assistantDir, `${safe}.json`);
}

function defaultState(): AssistantState {
  const now = nowPartsInTimezone("Asia/Shanghai");
  const defaultMorning = "09:00";
  const defaultEvening = "21:30";
  return {
    config: {
      enabled: true,
      timezone: "Asia/Shanghai",
      morningTime: defaultMorning,
      eveningTime: defaultEvening,
      eveningCheckEnabled: true,
      engine: "agy",
      model: "gemini-4-neon-high",
      // Prevent immediate unsolicited triggers on first-time initialization if already past today's slot
      lastMorningDate: now.time >= defaultMorning ? now.date : undefined,
      lastEveningDate: now.time >= defaultEvening ? now.date : undefined,
    },
    nextSeq: 1,
    items: [],
    updatedAt: new Date().toISOString(),
  };
}

export function getAssistantState(username: string): AssistantState {
  const cached = stateCache.get(username);
  if (cached) return cached;
  const fp = stateFile(username);
  if (existsSync(fp)) {
    try {
      const parsed = JSON.parse(readFileSync(fp, "utf8")) as AssistantState;
      if (parsed && parsed.config && Array.isArray(parsed.items)) {
        stateCache.set(username, parsed);
        return parsed;
      }
    } catch {
      // fall through
    }
  }
  const fresh = defaultState();
  saveAssistantState(username, fresh);
  return fresh;
}

function saveAssistantState(username: string, state: AssistantState) {
  state.updatedAt = new Date().toISOString();
  stateCache.set(username, state);
  const fp = stateFile(username);
  const tmp = `${fp}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, fp);
}

export function getAssistantThreadId(username: string): string | undefined {
  return getAssistantState(username).config.threadId;
}

export function ensureAssistantThread(user: UserInfo): Thread {
  const state = getAssistantState(user.username);
  const existing = state.config.threadId
    ? listThreads(user.username).find((t) => t.id === state.config.threadId)
    : undefined;
  if (existing) return existing;

  const ts = new Date().toISOString();
  const rootDir = user.roots[0];
  const thread: Thread = {
    id: randomUUID(),
    owner: user.username,
    title: "个人助理 · 每日事务",
    projectPath: rootDir,
    engine: state.config.engine,
    model: state.config.model,
    effort: state.config.effort,
    pinned: true,
    engineSessions: {},
    messages: [],
    createdAt: ts,
    updatedAt: ts,
  };
  saveThread(thread);
  state.config.threadId = thread.id;
  saveAssistantState(user.username, state);
  return thread;
}

function normalizeReminderAt(raw: string, tz: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // If YYYY-MM-DD (date only), attach 09:00 in user's timezone
  if (DATE_RE.test(trimmed)) {
    const { isoOffset } = nowPartsInTimezone(tz);
    return `${trimmed}T09:00:00${isoOffset}`;
  }
  // If YYYY-MM-DD HH:mm or YYYY-MM-DDTHH:mm (no offset), attach user's timezone offset
  const localMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    const { isoOffset } = nowPartsInTimezone(tz);
    return `${localMatch[1]}T${localMatch[2]}:${localMatch[3] || "00"}${isoOffset}`;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function parseRemindersInput(input: unknown, tz: string): AssistantReminder[] {
  if (!Array.isArray(input)) return [];
  const out: AssistantReminder[] = [];
  for (const r of input) {
    if (typeof r === "string") {
      const iso = normalizeReminderAt(r, tz);
      if (iso) out.push({ id: randomUUID().slice(0, 8), at: iso, sent: false });
    } else if (r && typeof r === "object") {
      const obj = r as Record<string, unknown>;
      const rawAt = typeof obj.at === "string" ? obj.at : "";
      const iso = normalizeReminderAt(rawAt, tz);
      if (iso) {
        out.push({
          id: typeof obj.id === "string" && obj.id ? obj.id : randomUUID().slice(0, 8),
          at: iso,
          label: typeof obj.label === "string" && obj.label.trim() ? obj.label.trim().slice(0, 60) : undefined,
          sent: Boolean(obj.sent),
          sentAt: typeof obj.sentAt === "string" ? obj.sentAt : undefined,
        });
      }
    }
  }
  return out;
}

export function createAssistantItem(
  username: string,
  payload: {
    title: string;
    notes?: string;
    category?: string;
    priority?: string;
    dueDate?: string;
    dueTime?: string;
    remindBeforeDays?: number;
    reminders?: unknown;
    recurrence?: string;
  }
): AssistantItem {
  const state = getAssistantState(username);
  const title = (payload.title || "").trim();
  if (!title) throw new HttpError(400, "事务标题不能为空");

  const tz = state.config.timezone || "Asia/Shanghai";
  const category = VALID_CATEGORIES.has(payload.category as AssistantCategory)
    ? (payload.category as AssistantCategory)
    : "other";
  const priority = VALID_PRIORITIES.has(payload.priority as AssistantPriority)
    ? (payload.priority as AssistantPriority)
    : "medium";
  const recurrence = VALID_RECURRENCES.has(payload.recurrence as AssistantRecurrence)
    ? (payload.recurrence as AssistantRecurrence)
    : "none";

  let dueDate: string | undefined;
  if (typeof payload.dueDate === "string" && payload.dueDate.trim()) {
    const d = payload.dueDate.trim();
    if (!DATE_RE.test(d)) throw new HttpError(400, "截止日期格式须为 YYYY-MM-DD");
    dueDate = d;
  }

  let dueTime: string | undefined;
  if (typeof payload.dueTime === "string" && payload.dueTime.trim()) {
    const t = payload.dueTime.trim();
    if (!TIME_RE.test(t)) throw new HttpError(400, "时间格式须为 HH:mm");
    dueTime = t;
  }

  const reminders = parseRemindersInput(payload.reminders, tz);

  // Convenience shortcut: remindBeforeDays (e.g. 1 = remind 1 day before dueDate at user's morningTime)
  if (
    typeof payload.remindBeforeDays === "number" &&
    Number.isFinite(payload.remindBeforeDays) &&
    payload.remindBeforeDays >= 0 &&
    dueDate
  ) {
    const days = Math.round(payload.remindBeforeDays);
    const remindYmd = addDaysYmd(dueDate, -days);
    const { isoOffset } = nowPartsInTimezone(tz);
    const remindAt = `${remindYmd}T${state.config.morningTime || "09:00"}:00${isoOffset}`;
    if (!reminders.some((r) => r.at === remindAt)) {
      reminders.push({
        id: randomUUID().slice(0, 8),
        at: remindAt,
        label: days === 0 ? "当天提醒" : `提前 ${days} 天提醒`,
        sent: false,
      });
    }
  }

  const id = `T${String(state.nextSeq).padStart(3, "0")}`;
  state.nextSeq += 1;
  const nowIso = new Date().toISOString();
  const item: AssistantItem = {
    id,
    title: title.slice(0, 140),
    notes: typeof payload.notes === "string" && payload.notes.trim() ? payload.notes.trim().slice(0, 1000) : undefined,
    category,
    priority,
    status: "pending",
    dueDate,
    dueTime,
    reminders,
    recurrence,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.items.unshift(item);
  saveAssistantState(username, state);
  return item;
}

export function updateAssistantItem(
  username: string,
  itemId: string,
  patch: Record<string, unknown>
): AssistantItem {
  const state = getAssistantState(username);
  const item = state.items.find((x) => x.id.toLowerCase() === itemId.trim().toLowerCase());
  if (!item) throw new HttpError(404, `未找到事务 ${itemId}`);

  const tz = state.config.timezone || "Asia/Shanghai";
  const prevStatus = item.status;

  if (typeof patch.title === "string" && patch.title.trim()) item.title = patch.title.trim().slice(0, 140);
  if (patch.notes !== undefined) {
    item.notes = typeof patch.notes === "string" && patch.notes.trim() ? patch.notes.trim().slice(0, 1000) : undefined;
  }
  if (typeof patch.category === "string" && VALID_CATEGORIES.has(patch.category as AssistantCategory)) {
    item.category = patch.category as AssistantCategory;
  }
  if (typeof patch.priority === "string" && VALID_PRIORITIES.has(patch.priority as AssistantPriority)) {
    item.priority = patch.priority as AssistantPriority;
  }
  if (typeof patch.recurrence === "string" && VALID_RECURRENCES.has(patch.recurrence as AssistantRecurrence)) {
    item.recurrence = patch.recurrence as AssistantRecurrence;
  }
  if (patch.dueDate !== undefined) {
    if (!patch.dueDate) item.dueDate = undefined;
    else if (typeof patch.dueDate === "string" && DATE_RE.test(patch.dueDate.trim())) {
      item.dueDate = patch.dueDate.trim();
    } else {
      throw new HttpError(400, "截止日期格式须为 YYYY-MM-DD");
    }
  }
  if (patch.dueTime !== undefined) {
    if (!patch.dueTime) item.dueTime = undefined;
    else if (typeof patch.dueTime === "string" && TIME_RE.test(patch.dueTime.trim())) {
      item.dueTime = patch.dueTime.trim();
    } else {
      throw new HttpError(400, "时间格式须为 HH:mm");
    }
  }
  if (patch.reminders !== undefined) {
    item.reminders = parseRemindersInput(patch.reminders, tz);
  }
  if (typeof patch.addReminder === "string" && patch.addReminder.trim()) {
    const iso = normalizeReminderAt(patch.addReminder, tz);
    if (iso) {
      item.reminders.push({
        id: randomUUID().slice(0, 8),
        at: iso,
        label: typeof patch.addReminderLabel === "string" ? patch.addReminderLabel.trim().slice(0, 60) : undefined,
        sent: false,
      });
    }
  }
  if (typeof patch.status === "string" && VALID_STATUSES.has(patch.status as AssistantStatus)) {
    item.status = patch.status as AssistantStatus;
    if (item.status === "done" && prevStatus !== "done") {
      item.completedAt = new Date().toISOString();
      // If recurring, automatically spawn the next cycle!
      if (item.recurrence !== "none" && item.dueDate) {
        const nextDue =
          item.recurrence === "daily"
            ? addDaysYmd(item.dueDate, 1)
            : item.recurrence === "weekly"
              ? addDaysYmd(item.dueDate, 7)
              : addMonthsYmd(item.dueDate, 1);
        const alreadySpawned = state.items.some(
          (other) => other.status === "pending" && other.title === item.title && other.dueDate === nextDue
        );
        if (!alreadySpawned) {
          const nextId = `T${String(state.nextSeq).padStart(3, "0")}`;
          state.nextSeq += 1;
          const nowIso = new Date().toISOString();
          state.items.unshift({
            id: nextId,
            title: item.title,
            notes: item.notes,
            category: item.category,
            priority: item.priority,
            status: "pending",
            dueDate: nextDue,
            dueTime: item.dueTime,
            reminders: [],
            recurrence: item.recurrence,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }
    } else if (item.status !== "done") {
      item.completedAt = undefined;
    }
  }

  item.updatedAt = new Date().toISOString();
  saveAssistantState(username, state);
  return item;
}

export function deleteAssistantItem(username: string, itemId: string): boolean {
  const state = getAssistantState(username);
  const before = state.items.length;
  state.items = state.items.filter((x) => x.id.toLowerCase() !== itemId.trim().toLowerCase());
  if (state.items.length !== before) {
    saveAssistantState(username, state);
    return true;
  }
  return false;
}

export function updateAssistantConfig(username: string, patch: Record<string, unknown>): AssistantConfig {
  const state = getAssistantState(username);
  const cfg = state.config;
  const now = nowPartsInTimezone(typeof patch.timezone === "string" ? patch.timezone : cfg.timezone);

  if (typeof patch.enabled === "boolean") cfg.enabled = patch.enabled;
  if (typeof patch.eveningCheckEnabled === "boolean") cfg.eveningCheckEnabled = patch.eveningCheckEnabled;
  if (typeof patch.timezone === "string" && patch.timezone.trim()) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: patch.timezone.trim() }).format(new Date());
      cfg.timezone = patch.timezone.trim();
    } catch {
      throw new HttpError(400, "无效的时区名称");
    }
  }
  if (typeof patch.morningTime === "string" && patch.morningTime.trim()) {
    const t = patch.morningTime.trim();
    if (!TIME_RE.test(t)) throw new HttpError(400, "每日提醒时间格式须为 HH:mm (如 09:00)");
    cfg.morningTime = t;
    // If user reschedules to a future time today, allow today's morning reminder to fire at the new time!
    if (t > now.time) cfg.lastMorningDate = undefined;
  }
  if (typeof patch.eveningTime === "string" && patch.eveningTime.trim()) {
    const t = patch.eveningTime.trim();
    if (!TIME_RE.test(t)) throw new HttpError(400, "晚间跟进时间格式须为 HH:mm (如 21:30)");
    cfg.eveningTime = t;
    if (t > now.time) cfg.lastEveningDate = undefined;
  }
  if (patch.engine !== undefined) {
    if (!isEngine(patch.engine)) throw new HttpError(400, "无效的 AI 引擎");
    if (patch.engine === "claude") {
      throw new HttpError(400, "为避免消费级订阅触发自动化风控，个人助理定时简报暂不支持使用 Claude，请改用 AGY 或 Codex");
    }
    cfg.engine = patch.engine;
  }
  if (patch.model !== undefined) {
    cfg.model = typeof patch.model === "string" && patch.model.trim() ? patch.model.trim() : undefined;
  }
  if (patch.effort !== undefined) {
    cfg.effort = typeof patch.effort === "string" && patch.effort.trim() ? patch.effort.trim() : undefined;
  }

  saveAssistantState(username, state);

  // Sync dedicated Assistant thread's engine/model if it already exists
  if (cfg.threadId) {
    const thread = listThreads(username).find((t) => t.id === cfg.threadId);
    if (thread) {
      thread.engine = cfg.engine;
      thread.model = cfg.model;
      thread.effort = cfg.effort;
      saveThread(thread);
    }
  }

  return cfg;
}

export function buildAssistantContextBlock(username: string): string {
  const state = getAssistantState(username);
  const cfg = state.config;
  const now = nowPartsInTimezone(cfg.timezone);
  const active = state.items.filter((i) => i.status === "pending" || i.status === "in_progress");
  const recentDone = state.items.filter((i) => i.status === "done").slice(0, 5);

  const formatRow = (i: AssistantItem) => {
    const remStr = i.reminders
      .filter((r) => !r.sent)
      .map((r) => `${r.label ? r.label + ":" : ""}${r.at.slice(0, 16).replace("T", " ")}`)
      .join("; ");
    return `| ${i.id} | ${i.status} | ${i.priority} | ${i.category} | ${i.dueDate || "-"} ${i.dueTime || ""} | ${i.title} | ${remStr || "-"} | ${i.notes || ""} |`;
  };

  const rows = active.length
    ? active.map(formatRow).join("\n")
    : "| (暂无待办) | - | - | - | - | - | - | - |";

  const doneSummary = recentDone.length
    ? `\n最近已完成：${recentDone.map((i) => `${i.id}(${i.title})`).join("、")}`
    : "";

  return [
    `[Personal Assistant Context — Shared Table & Skill]`,
    `当前时间：${now.date} ${now.time} (${now.weekday}, ${cfg.timezone})`,
    `每日提醒时间：${cfg.morningTime} | 晚间未完成追问：${cfg.eveningCheckEnabled ? cfg.eveningTime : "已关闭"} | 自动提醒：${cfg.enabled ? "开启" : "暂停"}`,
    `当前有效事务表（共 ${active.length} 项）：`,
    `| ID | 状态 | 优先级 | 分类 | 截止时间 | 事项 | 待发提醒 | 备注 |`,
    `|---|---|---|---|---|---|---|---|`,
    rows,
    doneSummary,
    `操作规则（完整规范见 ~/.agents/skills/personal-assistant/SKILL.md）：`,
    `- 任何新增、修改、标已完成、删除事务或修改每日/晚间提醒时间，务必使用命令行工具 \`rs-assistant\` 持久化写入共享表（不要只口头答应，也不要使用 AGY 内置 schedule 工具）。`,
    `- 常用命令：\`rs-assistant add --title "..." --due YYYY-MM-DD [--remind-before-days 1 | --remind "YYYY-MM-DD HH:mm"] [--priority high|medium|low] [--category deadline|research|meeting|personal] [--recurrence none|daily|weekly|monthly] [--notes "..."]\``,
    `- 标记完成：\`rs-assistant done T001\`；修改：\`rs-assistant update T001 --due YYYY-MM-DD --title "..."\`；删除：\`rs-assistant delete T001\`；修改提醒时间：\`rs-assistant config --morning 08:30 --evening 22:00\`。`,
    ``,
  ].join("\n");
}

async function sendAssistantNotify(owner: string, title: string, body: string, threadId?: string) {
  // 1. Native PWA Web Push (iOS 16.4+ Home Screen App & Desktop)
  void sendWebPushToUser(owner, {
    title,
    body,
    url: threadId ? `/?thread=${encodeURIComponent(threadId)}` : "/",
    tag: "personal-assistant",
  }).catch(() => {});

  // 2. Optional Bark push if configured
  const prefs = getUserPrefs(owner);
  if (!prefs.barkUrl) return;
  const endpoint = `${prefs.barkUrl.replace(/\/+$/, "")}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        body: body.slice(0, 260),
        group: "Personal Assistant",
        ...(publicBaseUrl.startsWith("https://")
          ? {
              url: threadId
                ? `${publicBaseUrl}/?thread=${encodeURIComponent(threadId)}`
                : `${publicBaseUrl}/`,
            }
          : {}),
      }),
      signal: controller.signal,
    });
  } catch {
    // ignore push errors
  } finally {
    clearTimeout(timer);
  }
}

export async function triggerAssistantTurn(
  user: UserInfo,
  kind: "morning" | "evening" | "reminder",
  prompt: string,
  barkTitle: string,
  barkBody: string
) {
  const state = getAssistantState(user.username);
  const cfg = state.config;
  const thread = ensureAssistantThread(user);

  // Send immediate native PWA Web Push (+ Bark if configured)
  void sendAssistantNotify(user.username, barkTitle, barkBody, thread.id);

  // If the assistant thread is currently busy with a live chat, skip spawning a conflicting run
  if (getActive(thread.id)) return { triggered: false, reason: "busy", threadId: thread.id };

  const configured: EngineId = isEngine(cfg.engine) ? cfg.engine : "agy";
  // Never fire unattended cron assistant briefings via consumer Claude subscription
  const engine: EngineId = configured === "claude" ? "agy" : configured;
  const res = startRun(
    user,
    thread,
    engine,
    prompt,
    "auto",
    undefined,
    engine === configured ? cfg.model : undefined,
    engine === "codex" ? cfg.effort : undefined
  );
  return { triggered: true, kind, threadId: thread.id, runId: res.runId };
}

async function tickUserAssistant(user: UserInfo) {
  if (triggeringUsers.has(user.username)) return;
  const state = getAssistantState(user.username);
  const cfg = state.config;
  if (!cfg.enabled) return;

  triggeringUsers.add(user.username);
  try {
    const now = nowPartsInTimezone(cfg.timezone);
    const nowMs = Date.now();

    // 1. Check exact per-item reminders (e.g. "提前一天提醒注册ACL")
    const dueReminders: Array<{ item: AssistantItem; reminder: AssistantReminder }> = [];
    for (const item of state.items) {
      if (item.status !== "pending" && item.status !== "in_progress") continue;
      for (const rem of item.reminders) {
        if (rem.sent) continue;
        const atMs = Date.parse(rem.at);
        if (Number.isFinite(atMs) && nowMs >= atMs) {
          rem.sent = true;
          rem.sentAt = new Date(nowMs).toISOString();
          dueReminders.push({ item, reminder: rem });
        }
      }
    }
    if (dueReminders.length > 0) {
      saveAssistantState(user.username, state);
      const summaryLines = dueReminders
        .map(({ item, reminder }) => `- [${item.id}] ${item.title}${item.dueDate ? `（截止 ${item.dueDate}${item.dueTime ? " " + item.dueTime : ""}）` : ""}${reminder.label ? ` · ${reminder.label}` : ""}`)
        .join("\n");
      const prompt = `[定时事务提醒触发 · ${now.date} ${now.time}]\n以下预约提醒刚刚到点：\n${summaryLines}\n\n请用简洁温暖的中文提醒用户，说明距离截止还有多久，并询问是否已经完成或需要调整时间。`;
      await triggerAssistantTurn(
        user,
        "reminder",
        prompt,
        `事务提醒 · ${dueReminders[0].item.title}`,
        summaryLines
      );
      return;
    }

    // 2. Daily morning briefing
    if (cfg.lastMorningDate !== now.date && now.time >= cfg.morningTime) {
      cfg.lastMorningDate = now.date;
      saveAssistantState(user.username, state);
      const active = state.items.filter((i) => i.status === "pending" || i.status === "in_progress");
      const overdueCount = active.filter((i) => i.dueDate && i.dueDate < now.date).length;
      const todayCount = active.filter((i) => i.dueDate === now.date).length;
      const prompt = `[每日事务简报 · ${now.date} ${now.time} ${now.weekday}]\n请根据共享事务表为用户提供今日简报：\n1. 标出已逾期与今天必须完成的重点事项；\n2. 列出未来 7 天内即将到来的关键截止日期/会议；\n3. 给出简洁的今日推进建议，并询问今天有没有新增事务要记下来。`;
      await triggerAssistantTurn(
        user,
        "morning",
        prompt,
        `每日简报 (${now.date})`,
        `今日待办 ${todayCount} 项，逾期 ${overdueCount} 项，总待办 ${active.length} 项`
      );
      return;
    }

    // 3. Evening unfinished check-in (ONLY triggers if today/overdue items are still NOT done!)
    if (cfg.eveningCheckEnabled && cfg.lastEveningDate !== now.date && now.time >= cfg.eveningTime) {
      cfg.lastEveningDate = now.date;
      saveAssistantState(user.username, state);
      const unfinishedToday = state.items.filter(
        (i) =>
          (i.status === "pending" || i.status === "in_progress") &&
          ((i.dueDate && i.dueDate <= now.date) || i.status === "in_progress")
      );
      if (unfinishedToday.length > 0) {
        const listStr = unfinishedToday
          .map((i) => `- [${i.id}] ${i.title}${i.dueDate ? ` (${i.dueDate})` : ""}`)
          .join("\n");
        const prompt = `[晚间事务跟进 · ${now.date} ${now.time}]\n以下今日/逾期事务尚未标记完成：\n${listStr}\n\n请用轻松简洁的中文向用户确认：哪些已经做完了（用户回复后你将用 rs-assistant 标记完成）？哪些还没来得及做、需要帮你顺延到明天或改期？`;
        await triggerAssistantTurn(
          user,
          "evening",
          prompt,
          `晚间确认 · 还有 ${unfinishedToday.length} 项今日事务未完成`,
          listStr
        );
      }
    }
  } finally {
    triggeringUsers.delete(user.username);
  }
}

export function startAssistantLoop() {
  if (assistantTicker) return;
  assistantTicker = setInterval(() => {
    for (const acc of accounts) {
      void tickUserAssistant(acc.user).catch(() => {});
    }
  }, 20_000);
  assistantTicker.unref();
}

export function stopAssistantLoop() {
  if (assistantTicker) {
    clearInterval(assistantTicker);
    assistantTicker = undefined;
  }
}

// --- Express Handlers ---

export function getAssistantHandler(req: Request, res: Response) {
  const state = getAssistantState(req.user.username);
  const now = nowPartsInTimezone(state.config.timezone);
  res.json({ state, today: now.date, nowTime: now.time, weekday: now.weekday });
}

export function openAssistantThreadHandler(req: Request, res: Response) {
  const thread = ensureAssistantThread(req.user);
  const state = getAssistantState(req.user.username);
  const now = nowPartsInTimezone(state.config.timezone);
  res.json({ thread, state, today: now.date, nowTime: now.time, weekday: now.weekday });
}

export function updateAssistantConfigHandler(req: Request, res: Response) {
  const config = updateAssistantConfig(req.user.username, (req.body ?? {}) as Record<string, unknown>);
  res.json({ config, state: getAssistantState(req.user.username) });
}

export function createAssistantItemHandler(req: Request, res: Response) {
  const item = createAssistantItem(req.user.username, req.body ?? {});
  res.json({ item, state: getAssistantState(req.user.username) });
}

export function updateAssistantItemHandler(req: Request, res: Response) {
  const item = updateAssistantItem(req.user.username, String(req.params.id), (req.body ?? {}) as Record<string, unknown>);
  res.json({ item, state: getAssistantState(req.user.username) });
}

export function deleteAssistantItemHandler(req: Request, res: Response) {
  const ok = deleteAssistantItem(req.user.username, String(req.params.id));
  res.json({ ok, state: getAssistantState(req.user.username) });
}

export async function triggerAssistantHandler(req: Request, res: Response) {
  const kind = req.body?.kind === "evening" ? "evening" : "morning";
  const state = getAssistantState(req.user.username);
  const now = nowPartsInTimezone(state.config.timezone);
  const active = state.items.filter((i) => i.status === "pending" || i.status === "in_progress");
  const prompt =
    kind === "evening"
      ? `[手动触发晚间跟进 · ${now.date} ${now.time}]\n请核对今天及已逾期的未完成事务，简短询问我哪些已完成、哪些需要改期。`
      : `[手动触发每日简报 · ${now.date} ${now.time} ${now.weekday}]\n请帮我梳理今天的事务清单、近期重要截止日期和优先推进建议。`;
  const result = await triggerAssistantTurn(
    req.user,
    kind,
    prompt,
    kind === "evening" ? "个人助理 · 晚间事务核对" : "个人助理 · 事务简报",
    `当前共有 ${active.length} 项待办事务`
  );
  res.json(result);
}

// --- Loopback internal CLI handler (`rs-assistant`) ---

export function internalAssistantAction(owner: string, body: Record<string, unknown>) {
  const action = String(body.action || "");
  if (action === "list" || action === "status") {
    const state = getAssistantState(owner);
    const now = nowPartsInTimezone(state.config.timezone);
    return { state, today: now.date, nowTime: now.time, weekday: now.weekday };
  }
  if (action === "add") {
    const item = createAssistantItem(owner, body as any);
    return { item };
  }
  if (action === "update") {
    const id = String(body.id || "");
    if (!id) throw new HttpError(400, "Missing id");
    const item = updateAssistantItem(owner, id, body);
    return { item };
  }
  if (action === "done") {
    const id = String(body.id || "");
    if (!id) throw new HttpError(400, "Missing id");
    const item = updateAssistantItem(owner, id, { status: "done" });
    return { item };
  }
  if (action === "delete") {
    const id = String(body.id || "");
    if (!id) throw new HttpError(400, "Missing id");
    const ok = deleteAssistantItem(owner, id);
    return { ok };
  }
  if (action === "config") {
    const config = updateAssistantConfig(owner, body);
    return { config };
  }
  throw new HttpError(400, `Unknown assistant action: ${action}`);
}
