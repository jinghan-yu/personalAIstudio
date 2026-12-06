import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Request, Response } from "express";
import { allowFriendClaude, cliEnv, dataDir, keychainPassword } from "./config";
import { executableExists } from "./runners";
import { EngineId } from "./types";

export interface EngineModelOption {
  id: string;
  label: string;
  efforts?: string[];
}

export interface QuotaBucket {
  label: string;
  sublabel?: string;
  remainingPercent: number;
  resetAt?: string;
}

export interface EngineQuotaInfo {
  status: "ok" | "unauthenticated" | "unavailable";
  plan?: string;
  updatedAt?: string;
  note?: string;
  buckets: QuotaBucket[];
}

export interface EngineMeta {
  available: boolean;
  defaultModel?: string;
  models: EngineModelOption[];
  quota: EngineQuotaInfo;
}

export interface EnginesMetaResponse {
  fetchedAt: string;
  engines: Record<EngineId, EngineMeta>;
}

const CACHE_TTL_MS = 60_000;
let cachedMeta: { ts: number; data: EnginesMetaResponse } | null = null;

function execText(cmd: string, args: string[], timeoutMs = 15_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: cliEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (c: string) => { stdout += c; });
    child.stderr?.setEncoding("utf8").on("data", (c: string) => { stderr += c; });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1000).unref();
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: err.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function ensureKeychainUnlocked() {
  if (process.platform === "darwin" && keychainPassword) {
    await execText(
      "/usr/bin/security",
      ["unlock-keychain", "-p", keychainPassword, path.join(homedir(), "Library/Keychains/login.keychain-db")],
      6000
    );
  }
}

async function loadAgyMeta(): Promise<EngineMeta> {
  const available = executableExists("agy");
  if (!available) {
    return {
      available: false,
      models: [],
      quota: { status: "unavailable", note: "agy CLI 未安装", buckets: [] },
    };
  }

  await ensureKeychainUnlocked();
  const [modelsRes, usageRes] = await Promise.all([
    execText("agy", ["models"], 15_000),
    execText("agy", ["usage"], 15_000),
  ]);

  const models: EngineModelOption[] = [];
  for (const line of modelsRes.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Fetching") || !trimmed.includes("\t")) continue;
    const [id, label] = trimmed.split("\t").map((s) => s.trim());
    if (id && label) models.push({ id, label });
  }

  const buckets: QuotaBucket[] = [];
  for (const line of usageRes.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes("\t")) continue;
    const parts = trimmed.split("\t").map((s) => s.trim());
    if (parts.length < 3) continue;
    const [group, metric, pctStr, resetStr] = parts;
    const pct = Number.parseFloat(pctStr.replace("%", ""));
    if (!Number.isFinite(pct)) continue;
    const isEpoch = resetStr?.startsWith("1970-01-01");
    buckets.push({
      label: group,
      sublabel: metric.replace(/ Limit Remaining$/i, ""),
      remainingPercent: Math.max(0, Math.min(100, pct)),
      resetAt: resetStr && !isEpoch ? resetStr : undefined,
    });
  }

  const unauth =
    /authentication required|not logged in/i.test(modelsRes.stderr + usageRes.stderr + usageRes.stdout);

  return {
    available: true,
    defaultModel: models[0]?.id,
    models,
    quota: unauth
      ? { status: "unauthenticated", note: "AGY 尚未登录", buckets: [] }
      : buckets.length > 0
        ? { status: "ok", updatedAt: new Date().toISOString(), buckets }
        : { status: "unavailable", note: "暂未读取到 AGY 额度", buckets: [] },
  };
}

function findRecentCodexSessionFiles(rootDir: string, limit = 10): string[] {
  const results: Array<{ file: string; mtime: number }> = [];
  function walk(dir: string, depth: number) {
    if (depth > 4 || !existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          results.push({ file: full, mtime: statSync(full).mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  }
  walk(rootDir, 0);
  return results
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((r) => r.file);
}

function windowLabel(minutes?: number): string {
  if (!minutes || !Number.isFinite(minutes)) return "Quota";
  if (minutes >= 10000) return `Weekly (${Math.round(minutes / 1440)}d)`;
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}d Window`;
  return `${Math.round(minutes / 60)}h Window`;
}

function loadCodexMeta(): EngineMeta {
  const available = executableExists("codex");
  const codexDir = path.join(homedir(), ".codex");
  if (!available) {
    return {
      available: false,
      models: [],
      quota: { status: "unavailable", note: "codex CLI 未安装", buckets: [] },
    };
  }

  const models: EngineModelOption[] = [];
  const cachePath = path.join(codexDir, "models_cache.json");
  if (existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as { models?: any[] };
      for (const m of parsed.models ?? []) {
        if (!m || m.visibility === "hide") continue;
        const id = m.slug || m.id;
        if (!id) continue;
        const efforts = Array.isArray(m.supported_reasoning_levels)
          ? m.supported_reasoning_levels.map((r: any) => r?.effort).filter((e: any) => typeof e === "string")
          : undefined;
        models.push({
          id: String(id),
          label: String(m.display_name || id),
          efforts: efforts?.length ? efforts : undefined,
        });
      }
    } catch {
      // ignore
    }
  }
  if (models.length === 0) {
    models.push({ id: "gpt-6.2-sol", label: "GPT-6.2-Sol", efforts: ["low", "medium", "high", "xhigh"] });
  }

  // Read latest rate_limits snapshot from Codex session rollouts
  let quota: EngineQuotaInfo = {
    status: "unavailable",
    note: "执行一次 Codex 对话后即可同步最新额度",
    buckets: [],
  };
  const authPath = path.join(codexDir, "auth.json");
  if (!existsSync(authPath)) {
    quota = { status: "unauthenticated", note: "Codex 尚未登录", buckets: [] };
  } else {
    const files = findRecentCodexSessionFiles(path.join(codexDir, "sessions"), 8);
    outer: for (const f of files) {
      try {
        const lines = readFileSync(f, "utf8").split("\n").reverse();
        for (const line of lines) {
          if (!line.includes("rate_limits")) continue;
          const ev = JSON.parse(line) as any;
          if (ev?.type === "event_msg" && ev?.payload?.type === "token_count" && ev?.payload?.rate_limits) {
            const rl = ev.payload.rate_limits;
            const buckets: QuotaBucket[] = [];
            for (const [slotName, slot] of [
              ["Primary", rl.primary],
              ["Secondary", rl.secondary],
            ] as const) {
              if (!slot || typeof slot.used_percent !== "number") continue;
              const rem = Math.max(0, Math.min(100, Math.round((100 - slot.used_percent) * 10) / 10));
              buckets.push({
                label: rl.limit_name || "Codex",
                sublabel: windowLabel(slot.window_minutes) || slotName,
                remainingPercent: rem,
                resetAt:
                  typeof slot.resets_at === "number" && slot.resets_at > 0
                    ? new Date(slot.resets_at * 1000).toISOString()
                    : undefined,
              });
            }
            if (buckets.length > 0) {
              quota = {
                status: "ok",
                plan: typeof rl.plan_type === "string" ? rl.plan_type : undefined,
                updatedAt: typeof ev.timestamp === "string" ? ev.timestamp : undefined,
                buckets,
              };
              break outer;
            }
          }
        }
      } catch {
        // skip unreadable file
      }
    }
  }

  return {
    available: true,
    defaultModel: models[0]?.id,
    models,
    quota,
  };
}

const CLAUDE_EFFORTS_FULL = ["low", "medium", "high", "xhigh", "max"];
const CLAUDE_EFFORTS_FAST = ["low", "medium", "high"];

function latestClaudeVersion(keys: string[], family: "opus" | "sonnet" | "haiku" | "fable"): string | undefined {
  const re = new RegExp(`^claude-${family}-(\\d+)(?:-(\\d+))?(?:-\\d{8})?$`);
  let best: { nums: number[]; label: string } | undefined;
  for (const key of keys) {
    const m = re.exec(key);
    if (!m) continue;
    const major = Number(m[1]);
    const minor = m[2] !== undefined ? Number(m[2]) : 0;
    const nums = [major, minor];
    if (
      !best ||
      nums[0] > best.nums[0] ||
      (nums[0] === best.nums[0] && nums[1] > best.nums[1])
    ) {
      best = { nums, label: m[2] !== undefined ? `${major}.${minor}` : `${major}` };
    }
  }
  return best?.label;
}

function formatClaudeOptionLabel(rawId: string, fallbackLabel?: string): string {
  const ctxMatch = /\[([^\]]+)\]$/.exec(rawId);
  const ctxSuffix = ctxMatch ? ` (${ctxMatch[1].toUpperCase()})` : "";
  const base = rawId.replace(/\[[^\]]+\]$/, "");
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(base);
  if (m) {
    const family = m[1].charAt(0).toUpperCase() + m[1].slice(1);
    const ver = m[3] !== undefined ? `${m[2]}.${m[3]}` : m[2];
    return `Claude ${family} ${ver}${ctxSuffix}`;
  }
  return fallbackLabel ? `Claude ${fallbackLabel}${ctxSuffix}` : rawId;
}

function claudeWindowSublabel(key: string): string {
  if (key === "five_hour") return "5h Window";
  if (key === "seven_day") return "Weekly (7d)";
  if (key === "seven_day_opus") return "Opus (7d)";
  if (key === "seven_day_sonnet") return "Sonnet (7d)";
  return key.replace(/_/g, " ");
}

async function loadClaudeMeta(): Promise<EngineMeta> {
  const available = executableExists("claude");
  const claudeJson = path.join(homedir(), ".claude.json");
  const claudeCreds = path.join(homedir(), ".claude", ".credentials.json");

  let parsedJson: any = null;
  if (existsSync(claudeJson)) {
    try {
      parsedJson = JSON.parse(readFileSync(claudeJson, "utf8"));
    } catch {
      parsedJson = null;
    }
  }

  // Build dynamic model list with real version labels & supported --effort tiers
  const costKeys =
    parsedJson?.additionalModelCostsCache && typeof parsedJson.additionalModelCostsCache === "object"
      ? Object.keys(parsedJson.additionalModelCostsCache)
      : [];
  const opusVer = latestClaudeVersion(costKeys, "opus");
  const fableVer = latestClaudeVersion(costKeys, "fable");
  const sonnetVer = latestClaudeVersion(costKeys, "sonnet");
  const haikuVer = latestClaudeVersion(costKeys, "haiku");

  const models: EngineModelOption[] = [
    { id: "opus", label: opusVer ? `Claude Opus ${opusVer}` : "Claude Opus", efforts: CLAUDE_EFFORTS_FULL },
  ];

  // Include extra flagship options advertised in ~/.claude.json (e.g. claude-fable-5-2[1m])
  const seenIds = new Set<string>(["opus"]);
  if (Array.isArray(parsedJson?.additionalModelOptionsCache)) {
    for (const opt of parsedJson.additionalModelOptionsCache) {
      const val = typeof opt?.value === "string" ? opt.value.trim() : "";
      if (!val || seenIds.has(val)) continue;
      seenIds.add(val);
      models.push({
        id: val,
        label: formatClaudeOptionLabel(val, typeof opt?.label === "string" ? opt.label : undefined),
        efforts: CLAUDE_EFFORTS_FULL,
      });
    }
  }
  if (fableVer && !seenIds.has("fable")) {
    seenIds.add("fable");
    models.push({ id: "fable", label: `Claude Fable ${fableVer}`, efforts: CLAUDE_EFFORTS_FULL });
  }
  models.push(
    { id: "sonnet", label: sonnetVer ? `Claude Sonnet ${sonnetVer}` : "Claude Sonnet", efforts: CLAUDE_EFFORTS_FULL },
    { id: "haiku", label: haikuVer ? `Claude Haiku ${haikuVer}` : "Claude Haiku", efforts: CLAUDE_EFFORTS_FAST }
  );

  if (!available) {
    return {
      available: false,
      defaultModel: "opus",
      models,
      quota: { status: "unavailable", note: "claude CLI 未安装", buckets: [] },
    };
  }

  // Query local CLI auth status (zero network calls to Anthropic)
  let loggedIn = existsSync(claudeCreds);
  let plan: string | undefined;
  if (
    !loggedIn &&
    parsedJson?.oauthAccount &&
    typeof parsedJson.oauthAccount === "object" &&
    Object.keys(parsedJson.oauthAccount).length > 0
  ) {
    loggedIn = true;
  }

  const authRes = await execText("claude", ["auth", "status"], 8000);
  if (authRes.code === 0 && authRes.stdout.trim().startsWith("{")) {
    try {
      const st = JSON.parse(authRes.stdout.trim()) as any;
      if (typeof st.loggedIn === "boolean") loggedIn = st.loggedIn;
      if (typeof st.planTier === "string" && st.planTier) plan = st.planTier;
      else if (typeof st.subscriptionType === "string" && st.subscriptionType) plan = st.subscriptionType;
    } catch {
      // keep file-based fallback
    }
  }

  if (!loggedIn) {
    return {
      available,
      defaultModel: "opus",
      models,
      quota: {
        status: "unauthenticated",
        note: "尚未登录（请在宿主机终端运行 claude auth login 登录）",
        buckets: [],
      },
    };
  }

  // Read passive rate_limit_event snapshot captured from official Claude CLI stream-json runs
  const buckets: QuotaBucket[] = [];
  let updatedAt: string | undefined;
  const quotaFile = path.join(dataDir, "claude_quota.json");
  if (existsSync(quotaFile)) {
    try {
      const snap = JSON.parse(readFileSync(quotaFile, "utf8")) as any;
      if (typeof snap?.updatedAt === "string") updatedAt = snap.updatedAt;
      const windows = snap?.windows && typeof snap.windows === "object" ? snap.windows : {};
      const orderedKeys = [
        ...["five_hour", "seven_day"].filter((k) => k in windows),
        ...Object.keys(windows).filter((k) => k !== "five_hour" && k !== "seven_day"),
      ];
      const nowMs = Date.now();
      for (const k of orderedKeys) {
        const w = windows[k];
        if (!w || typeof w.utilization !== "number" || !Number.isFinite(w.utilization)) continue;
        const resetMs = typeof w.resetsAt === "number" && w.resetsAt > 0 ? w.resetsAt * 1000 : undefined;
        const expired = resetMs !== undefined && resetMs <= nowMs;
        const usedPct = w.utilization <= 1 ? w.utilization * 100 : w.utilization;
        const rem = expired ? 100 : Math.max(0, Math.min(100, Math.round((100 - usedPct) * 10) / 10));
        buckets.push({
          label: "Claude",
          sublabel: claudeWindowSublabel(k),
          remainingPercent: rem,
          resetAt: !expired && resetMs ? new Date(resetMs).toISOString() : undefined,
        });
      }
    } catch {
      // ignore corrupted snapshot
    }
  }

  return {
    available,
    defaultModel: "opus",
    models,
    quota: {
      status: "ok",
      plan,
      updatedAt,
      note:
        buckets.length > 0
          ? undefined
          : "已登录 Claude（完成一次对话后将自动同步 5 小时与 7 天真实剩余额度）",
      buckets,
    },
  };
}

function metaForUser(req: Request, data: EnginesMetaResponse): EnginesMetaResponse {
  if (req.user?.role === "admin" || allowFriendClaude) return data;
  return {
    ...data,
    engines: {
      ...data.engines,
      claude: {
        available: false,
        defaultModel: "opus",
        models: [],
        quota: {
          status: "unavailable",
          note: "Claude 个人订阅仅限管理员本人使用（防多人共享风控）",
          buckets: [],
        },
      },
    },
  };
}

export async function getEnginesMetaHandler(req: Request, res: Response) {
  const force = req.query.refresh === "1" || req.query.refresh === "true";
  const now = Date.now();
  let claudeSnapshotNewer = false;
  if (cachedMeta) {
    const quotaFile = path.join(dataDir, "claude_quota.json");
    if (existsSync(quotaFile)) {
      try {
        if (statSync(quotaFile).mtimeMs > cachedMeta.ts) claudeSnapshotNewer = true;
      } catch {
        // ignore
      }
    }
  }
  if (!force && !claudeSnapshotNewer && cachedMeta && now - cachedMeta.ts < CACHE_TTL_MS) {
    res.json(metaForUser(req, cachedMeta.data));
    return;
  }

  await ensureKeychainUnlocked();
  const [agy, claude] = await Promise.all([loadAgyMeta(), loadClaudeMeta()]);
  const codex = loadCodexMeta();

  const data: EnginesMetaResponse = {
    fetchedAt: new Date().toISOString(),
    engines: { agy, codex, claude },
  };
  cachedMeta = { ts: now, data };
  res.json(metaForUser(req, data));
}
