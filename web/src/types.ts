export type EngineId = "claude" | "codex" | "agy";
export type UserRole = "admin" | "friend";
export type RunMode = "auto" | "plan";

export interface UserInfo {
  username: string;
  role: UserRole;
  roots: string[];
}

export interface HealthInfo {
  ok: boolean;
  hostname: string;
  uptimeSec: number;
  engines: Record<EngineId, boolean>;
  shortcuts?: Array<{ label: string; cmd: string }>;
}

export interface ProjectInfo {
  id: string;
  name: string;
  folderName?: string;
  hasAlias?: boolean;
  hidden?: boolean;
  path: string;
  root: string;
  isRoot: boolean;
  isGit: boolean;
}

export interface Attachment {
  name: string;
  path: string;
  relativePath: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface ToolEvent {
  id: string;
  title: string;
  kind: "command" | "file" | "tool" | "info";
  status: "running" | "done" | "error";
  input?: string;
  output?: string;
}

export interface MessageUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  durationMs?: number;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  engine?: EngineId;
  model?: string;
  effort?: string;
  content: string;
  thinking?: string;
  tools?: ToolEvent[];
  attachments?: Attachment[];
  usage?: MessageUsage;
  status?: "queued" | "running" | "done" | "error" | "aborted";
  error?: string;
  midRun?: boolean;
  createdAt: string;
}

export interface Thread {
  id: string;
  owner: string;
  title: string;
  projectPath: string;
  engine: EngineId;
  model?: string;
  effort?: string;
  pinned?: boolean;
  engineSessions: Partial<Record<EngineId, string>>;
  messages: Message[];
  createdAt: string;
  updatedAt: string;
}

export interface ThreadSummary {
  id: string;
  title: string;
  projectPath: string;
  engine: EngineId;
  pinned?: boolean;
  messageCount: number;
  lastMessagePreview?: string;
  activeRunId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActiveRunInfo {
  runId: string;
  threadId: string;
  threadTitle: string;
  projectPath: string;
  engine: EngineId;
  status: string;
  startedAt: string;
  supportsMidRun?: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  relativePath: string;
  type: "file" | "dir";
  size: number;
  mtime: string;
}

export interface FileContentResponse {
  path: string;
  name: string;
  mimeType: string;
  isBinary: boolean;
  size: number;
  content?: string;
  url?: string;
}

export interface GitFileStatus {
  path: string;
  status: string;
  staged?: boolean;
}

export interface GitStatusResponse {
  isGit: boolean;
  branch?: string;
  files: GitFileStatus[];
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
}

export interface TerminalExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface UserPrefs {
  barkUrl?: string;
  notifyOnDone?: boolean;
  followedProjects?: string[];
  hiddenProjects?: string[];
  projectAliases?: Record<string, string>;
}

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

export type ScheduleKind = "shell" | "ai";
export type NotifyMode = "on_change" | "always" | "never";

export interface ScheduleRunRecord {
  at: string;
  status: "ok" | "error";
  changed: boolean;
  summary: string;
  output: string;
  threadId?: string;
}

export interface ScheduleTask {
  id: string;
  owner: string;
  name: string;
  enabled: boolean;
  kind: ScheduleKind;
  projectPath: string;
  intervalMinutes: number;
  notifyMode: NotifyMode;
  command?: string;
  engine?: EngineId;
  model?: string;
  prompt?: string;
  threadId?: string;
  lastRunAt?: string;
  nextRunAt?: string;
  lastStatus?: "ok" | "error" | "running";
  history: ScheduleRunRecord[];
  createdAt: string;
  updatedAt: string;
}

export type AssistantCategory = "research" | "deadline" | "meeting" | "personal" | "other";
export type AssistantPriority = "high" | "medium" | "low";
export type AssistantStatus = "pending" | "in_progress" | "done" | "cancelled";
export type AssistantRecurrence = "none" | "daily" | "weekly" | "monthly";

export interface AssistantReminder {
  id: string;
  at: string;
  label?: string;
  sent?: boolean;
  sentAt?: string;
}

export interface AssistantItem {
  id: string;
  title: string;
  notes?: string;
  category: AssistantCategory;
  priority: AssistantPriority;
  status: AssistantStatus;
  dueDate?: string;
  dueTime?: string;
  reminders: AssistantReminder[];
  recurrence: AssistantRecurrence;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface AssistantConfig {
  enabled: boolean;
  timezone: string;
  morningTime: string;
  eveningTime: string;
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

export interface AssistantSnapshot {
  state: AssistantState;
  today: string;
  nowTime: string;
  weekday: string;
}

export type StreamEvent =
  | { type: "snapshot"; message: Message; priorMessages?: Message[] }
  | { type: "status"; status: "queued" | "running" | "done" | "error" | "aborted"; engine: EngineId; messageId?: string }
  | { type: "text_delta"; delta: string; messageId?: string }
  | { type: "thinking_delta"; delta: string; messageId?: string }
  | { type: "tool_event"; tool: ToolEvent; messageId?: string }
  | { type: "usage"; usage: MessageUsage; messageId?: string }
  | { type: "user_injected"; userMessage: Message; beforeMessageId: string }
  | { type: "turn_split"; sealedMessage: Message; userMessage: Message; assistantMessage: Message }
  | { type: "done"; message: Message; priorMessages?: Message[] }
  | { type: "error"; error: string; messageId?: string };
