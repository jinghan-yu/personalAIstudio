import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { UserRole } from "./types";

const serverDir = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(serverDir, ".env"), quiet: true });

export const dataDir = path.join(serverDir, "data");
export const frontendDir = path.resolve(serverDir, "../web/dist");
export const port = Number(process.env.PORT || 8787);
export const publicBaseUrl = (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
export const vapidSubject =
  (process.env.VAPID_SUBJECT || "").trim() ||
  (publicBaseUrl.startsWith("https://") ? publicBaseUrl : "mailto:admin@example.com");
export const corsOrigin = process.env.CORS_ORIGIN;
export const keychainPassword = process.env.MACOS_KEYCHAIN_PASSWORD;
// Protect consumer Claude Pro/Max OAuth subscriptions from multi-user sharing bans (admin-only by default)
export const allowFriendClaude =
  process.env.ALLOW_FRIEND_CLAUDE === "1" || process.env.ALLOW_FRIEND_CLAUDE === "true";

export interface TerminalShortcut {
  label: string;
  cmd: string;
}

const defaultShortcuts: TerminalShortcut[] = [
  { label: "Git 状态", cmd: "git status -sb" },
  { label: "磁盘余量", cmd: "df -h ~" },
  { label: "GPU 状态", cmd: "nvidia-smi 2>/dev/null || echo 'No NVIDIA GPU on host'" },
  { label: "系统负载", cmd: "uptime && top -l 1 2>/dev/null | head -n 10 || free -h 2>/dev/null" },
];

export function loadTerminalShortcuts(): TerminalShortcut[] {
  const tryParse = (raw: string): TerminalShortcut[] | null => {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      const valid = parsed
        .filter((x) => x && typeof x.label === "string" && typeof x.cmd === "string" && x.label.trim() && x.cmd.trim())
        .slice(0, 12)
        .map((x) => ({ label: x.label.trim().slice(0, 32), cmd: x.cmd.trim().slice(0, 240) }));
      return valid.length ? valid : null;
    } catch {
      return null;
    }
  };
  const customFile = path.join(dataDir, "shortcuts.json");
  if (existsSync(customFile)) {
    const fromFile = tryParse(readFileSync(customFile, "utf8"));
    if (fromFile) return fromFile;
  }
  if (process.env.TERMINAL_SHORTCUTS) {
    const fromEnv = tryParse(process.env.TERMINAL_SHORTCUTS);
    if (fromEnv) return fromEnv;
  }
  return defaultShortcuts;
}
export const cliEnv = { ...process.env };
for (const key of ["ADMIN_PASSWORD", "FRIEND_PASSWORD", "EXTRA_FRIENDS", "AUTH_SECRET", "MACOS_KEYCHAIN_PASSWORD"]) {
  delete cliEnv[key];
}
export const executableDirs = [
  ...(process.env.PATH || "").split(path.delimiter).filter(directory => path.isAbsolute(directory)),
  "/opt/homebrew/bin", "/opt/homebrew/sbin", path.join(homedir(), ".local/bin"),
  "/usr/local/bin", "/usr/bin", "/bin",
];
cliEnv.PATH = executableDirs.join(path.delimiter);

mkdirSync(dataDir, { recursive: true, mode: 0o700 });

function loadSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  const target = path.join(dataDir, "secret.key");
  try {
    return readFileSync(target, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temp = path.join(dataDir, `secret-${randomBytes(16).toString("hex")}.tmp`);
  writeFileSync(temp, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temp);
  }
  return readFileSync(target, "utf8").trim();
}

export const internalApiSecret = randomBytes(24).toString("hex");
export function internalTokenFor(owner: string): string {
  return createHmac("sha256", internalApiSecret).update(owner).digest("hex");
}
export function verifyInternalToken(owner: string, token: string): boolean {
  if (!owner || !token) return false;
  const expected = Buffer.from(internalTokenFor(owner), "utf8");
  const actual = Buffer.from(token, "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export const authSecret = loadSecret();
if (!authSecret) throw new Error("Authentication secret is empty");

const defaultAdminRoot = path.join(homedir(), "workspace");
const defaultFriendRoot = path.join(homedir(), "friend_workspace");
function account(role: UserRole, username: string, password: string, roots: string) {
  const prefix = role.toUpperCase();
  return {
    user: {
      role,
      username: process.env[`${prefix}_USERNAME`] || username,
      roots: [...new Set((process.env[`${prefix}_ROOTS`] || roots)
        .split(",").map(root => root.trim()).filter(Boolean).map(root => path.resolve(root)))],
    },
    password: process.env[`${prefix}_PASSWORD`] || password,
  };
}

function parseExtraFriends() {
  const raw = (process.env.EXTRA_FRIENDS || "").trim();
  if (!raw) return [];
  return raw
    .split(";")
    .map(entry => entry.trim())
    .filter(Boolean)
    .map(entry => {
      const [username, password, rootsRaw] = entry.split(":");
      if (!username || !password || !rootsRaw) {
        throw new Error(`Invalid EXTRA_FRIENDS entry: ${entry}`);
      }
      const roots = [...new Set(rootsRaw.split(",").map(r => r.trim()).filter(Boolean).map(r => path.resolve(r)))];
      return {
        user: { role: "friend" as UserRole, username: username.trim(), roots },
        password,
      };
    });
}

const optionalDefaultFriend =
  process.env.FRIEND_USERNAME && process.env.FRIEND_PASSWORD
    ? [account("friend", "friend", "change-me", defaultFriendRoot)]
    : [];

export const accounts = [
  account("admin", "admin", "change-me", defaultAdminRoot),
  ...optionalDefaultFriend,
  ...parseExtraFriends(),
];
const seenUsernames = new Set<string>();
for (const entry of accounts) {
  if (seenUsernames.has(entry.user.username)) {
    throw new Error(`Duplicate account username: ${entry.user.username}`);
  }
  seenUsernames.add(entry.user.username);
}
