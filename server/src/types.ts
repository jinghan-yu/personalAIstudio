export type EngineId = "claude" | "codex" | "agy";
export type UserRole = "admin" | "friend";

export interface UserInfo {
  username: string;
  role: UserRole;
  roots: string[];
}

export interface Attachment {
  name: string;
  path: string;         // absolute path on server
  relativePath: string; // relative to projectPath
  mimeType: string;
  size: number;
  url: string;          // "/api/files/raw?path=<encoded>"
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
  createdAt: string; // ISO string
}

export interface Thread {
  id: string;
  owner: string; // username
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

export const engines = ["claude", "codex", "agy"] as const;
export const isEngine = (value: unknown): value is EngineId =>
  engines.some(engine => engine === value);

export type RunStatus = NonNullable<Message["status"]>;
export type Mode = "auto" | "plan";
export type RunEvent =
  | { type: "status"; status: RunStatus; engine: EngineId }
  | { type: "text_delta" | "thinking_delta"; delta: string }
  | { type: "tool_event"; tool: ToolEvent }
  | { type: "usage"; usage: MessageUsage }
  | { type: "done"; message: Message }
  | { type: "error"; error: string };

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
