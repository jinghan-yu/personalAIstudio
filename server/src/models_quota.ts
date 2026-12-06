import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Request, Response } from "express";
import { allowFriendClaude, cliEnv, keychainPassword } from "./config";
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

function loadClaudeMeta(): EngineMeta {
  const available = executableExists("claude");
  const models: EngineModelOption[] = [
    { id: "default", label: "Claude Default" },
    { id: "opus", label: "Claude Opus" },
    { id: "sonnet", label: "Claude Sonnet" },
    { id: "haiku", label: "Claude Haiku" },
  ];

  // Check if Claude has local auth state (credentials file or oauth in ~/.claude.json)
  const claudeJson = path.join(homedir(), ".claude.json");
  const claudeCreds = path.join(homedir(), ".claude", ".credentials.json");
  let loggedIn = existsSync(claudeCreds);
  if (!loggedIn && existsSync(claudeJson)) {
    try {
      const parsed = JSON.parse(readFileSync(claudeJson, "utf8")) as any;
      if (parsed?.oauthAccount && typeof parsed.oauthAccount === "object" && Object.keys(parsed.oauthAccount).length > 0) {
        loggedIn = true;
      }
    } catch {
      // ignore
    }
  }

  return {
    available,
    defaultModel: "default",
    models,
    quota: loggedIn
      ? {
          status: "ok",
          note: "已登录 Claude（Pro/Max 订阅额度按 5 小时滚动窗口计费）",
          buckets: [],
        }
      : {
          status: "unauthenticated",
          note: "尚未登录（请在宿主机终端运行 claude 登录）",
          buckets: [],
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
        defaultModel: "default",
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
  if (!force && cachedMeta && now - cachedMeta.ts < CACHE_TTL_MS) {
    res.json(metaForUser(req, cachedMeta.data));
    return;
  }

  const agy = await loadAgyMeta();
  const codex = loadCodexMeta();
  const claude = loadClaudeMeta();

  const data: EnginesMetaResponse = {
    fetchedAt: new Date().toISOString(),
    engines: { agy, codex, claude },
  };
  cachedMeta = { ts: now, data };
  res.json(metaForUser(req, data));
}
