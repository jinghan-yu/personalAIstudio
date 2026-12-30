import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranchPlus,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  Pencil,
  Search,
  Send,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { withAuthUrl } from "../api";
import { groupAgyModels, pickAgyModelId, resolveAgySelection } from "../lib/modelGroups";
import type {
  Attachment,
  EngineId,
  EngineModelOption,
  Message,
  ProjectInfo,
  RunMode,
  ToolEvent,
} from "../types";
import { ENGINE_META, EngineIcon, EnginePill } from "./EngineBadge";
import { MarkdownView } from "./MarkdownView";

interface ChatCanvasProps {
  threadId?: string | null;
  threadTitle?: string;
  projects: ProjectInfo[];
  selectedProjectPath: string;
  projectName: string;
  messages: Message[];
  selectedEngine: EngineId;
  availableModels: EngineModelOption[];
  selectedModel: string;
  selectedEffort: string;
  mode: RunMode;
  isStreaming: boolean;
  canSteer?: boolean;
  steeringBusy?: boolean;
  activeRunEngine?: EngineId;
  uploading: boolean;
  pendingAttachments: Attachment[];
  onSelectProject: (projectPath: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onCreateWorktree: (projectPath: string, branchName: string) => Promise<void>;
  onSelectEngine: (engine: EngineId) => void;
  onSelectModel: (model: string) => void;
  onSelectEffort: (effort: string) => void;
  onChangeMode: (mode: RunMode) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onRemoveAttachment: (path: string) => void;
  onOpenWorkspaceFile?: (absPath: string, isDir: boolean) => void;
  onPreviewImage?: (url: string, name: string, downloadUrl: string) => void;
  onPreviewPdf?: (url: string, name: string, downloadUrl: string) => void;
  onDownloadFile?: (downloadUrl: string, name: string) => void;
}

const ThinkingCard = React.memo(function ThinkingCard({
  thinking,
  isRunning,
}: {
  thinking: string;
  isRunning: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="mb-2.5 rounded-xl overflow-hidden text-[12.5px] min-w-0 max-w-full"
      style={{
        backgroundColor: "var(--bg-surface-2)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full min-w-0 px-3 py-2 flex items-center gap-2 text-left cursor-pointer hover:bg-white/5 transition-colors"
        style={{ color: "var(--text-secondary)" }}
      >
        {isRunning ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
        ) : (
          <Brain className="w-3.5 h-3.5 text-purple-400 shrink-0" />
        )}
        <span className="font-medium flex-1 min-w-0 truncate">
          {isRunning ? "正在深度思考..." : "查看思考过程"}
        </span>
        {open ? <ChevronDown className="w-3.5 h-3.5 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0" />}
      </button>
      {open && (
        <div
          className="px-3.5 py-2.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-[12px] leading-relaxed max-h-[260px] overflow-y-auto overflow-x-hidden"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {thinking}
        </div>
      )}
    </div>
  );
});

const ToolStepsGroup = React.memo(function ToolStepsGroup({
  tools,
  isRunning,
}: {
  tools: ToolEvent[];
  isRunning: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const runningTool = isRunning
    ? [...tools].reverse().find((t) => t.status === "running")
    : undefined;
  const errorCount = tools.filter((t) => t.status === "error").length;

  // Compact summary by tool name prefix (e.g. "run_command ×8, read_file ×3")
  const summaryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tools) {
      const base = t.title.split(":")[0].trim() || "step";
      counts.set(base, (counts.get(base) || 0) + 1);
    }
    return Array.from(counts.entries())
      .slice(0, 4)
      .map(([k, v]) => (v > 1 ? `${k} ×${v}` : k))
      .join(" · ");
  }, [tools]);

  return (
    <div
      className="my-1 rounded-xl overflow-hidden text-[12px] min-w-0 max-w-full"
      style={{
        backgroundColor: "var(--bg-surface-2)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full min-w-0 px-3 py-2 flex items-center gap-2 text-left hover:bg-white/5 transition-colors cursor-pointer"
      >
        {runningTool ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
        ) : errorCount > 0 ? (
          <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        )}

        <span className="font-medium shrink-0" style={{ color: "var(--text-primary)" }}>
          {runningTool ? `执行中（第 ${tools.length} 步）` : `已执行 ${tools.length} 个步骤`}
        </span>

        <span className="font-mono text-[11px] truncate flex-1 min-w-0" style={{ color: "var(--text-muted)" }}>
          {runningTool ? runningTool.title : summaryCounts}
        </span>

        <span className="shrink-0 flex items-center gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
          <span className="hidden sm:inline">{expanded ? "收起" : "详情"}</span>
          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </span>
      </button>

      {expanded && (
        <div
          className="p-2 space-y-1.5 max-h-[360px] overflow-y-auto"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          {tools.map((tool) => (
            <ToolEventCard key={tool.id} tool={tool} isParentRunning={isRunning} />
          ))}
        </div>
      )}
    </div>
  );
});

const ToolEventCard = React.memo(function ToolEventCard({
  tool,
  isParentRunning,
}: {
  tool: ToolEvent;
  isParentRunning: boolean;
}) {
  const [open, setOpen] = useState(false);
  const hasDetails = Boolean(tool.input || tool.output);

  const Icon =
    tool.kind === "command"
      ? Terminal
      : tool.kind === "file"
        ? FileCode2
        : Wrench;

  return (
    <div
      className="rounded-xl overflow-hidden text-[12px] min-w-0 max-w-full"
      style={{
        backgroundColor: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <button
        type="button"
        onClick={() => hasDetails && setOpen((v) => !v)}
        className={`w-full min-w-0 px-3 py-2 flex items-center gap-2 text-left ${
          hasDetails ? "cursor-pointer hover:bg-white/5" : "cursor-default"
        } transition-colors`}
      >
        {tool.status === "running" && isParentRunning ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
        ) : tool.status === "error" ? (
          <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        )}
        <Icon className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span className="font-mono truncate flex-1 min-w-0" style={{ color: "var(--text-primary)" }}>
          {tool.title}
        </span>
        {hasDetails && (
          <span style={{ color: "var(--text-muted)" }}>
            {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
        )}
      </button>

      {open && hasDetails && (
        <div
          className="px-3 py-2 space-y-2 font-mono text-[11.5px] max-h-[260px] overflow-y-auto"
          style={{
            backgroundColor: "var(--code-bg)",
            borderTop: "1px solid var(--border-subtle)",
            color: "#cbd5e1",
          }}
        >
          {tool.input && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-0.5">Input</div>
              <pre className="m-0 whitespace-pre-wrap break-all">{tool.input}</pre>
            </div>
          )}
          {tool.output && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-0.5">Output</div>
              <pre className="m-0 whitespace-pre-wrap break-all">{tool.output}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

interface MessageRowProps {
  msg: Message;
  selectedEngine: EngineId;
  selectedProjectPath: string;
  isLatestUserTurn: boolean;
  canStop: boolean;
  isCopied: boolean;
  onEditMessage: (content: string, stopFirst?: boolean) => void;
  onCopyMessage: (id: string, content: string) => void;
  onStop: () => void;
  onOpenWorkspaceFile?: (absPath: string, isDir: boolean) => void;
  onPreviewImage?: (url: string, name: string, downloadUrl: string) => void;
  onPreviewPdf?: (url: string, name: string, downloadUrl: string) => void;
  onDownloadFile?: (downloadUrl: string, name: string) => void;
}

const MessageRow = React.memo(function MessageRow({
  msg,
  selectedEngine,
  selectedProjectPath,
  isLatestUserTurn,
  canStop,
  isCopied,
  onEditMessage,
  onCopyMessage,
  onStop,
  onOpenWorkspaceFile,
  onPreviewImage,
  onPreviewPdf,
  onDownloadFile,
}: MessageRowProps) {
  if (msg.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-1.5 min-w-0">
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2 max-w-[85%]">
            {msg.attachments.map((att) =>
              att.mimeType.startsWith("image/") ? (
                <button
                  key={att.path}
                  type="button"
                  onClick={() => {
                    const raw = withAuthUrl(att.url);
                    const dl = withAuthUrl(
                      att.url.includes("?") ? `${att.url}&download=1` : `${att.url}?download=1`
                    );
                    onPreviewImage?.(raw, att.name, dl);
                  }}
                  className="block overflow-hidden rounded-xl border max-w-[200px] cursor-zoom-in p-0 bg-transparent"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <img
                    src={withAuthUrl(att.url)}
                    alt={att.name}
                    className="max-h-[140px] object-cover"
                  />
                </button>
              ) : att.mimeType === "application/pdf" || /\.pdf$/i.test(att.name) ? (
                <button
                  key={att.path}
                  type="button"
                  onClick={() => {
                    const raw = withAuthUrl(att.url);
                    const dl = withAuthUrl(
                      att.url.includes("?") ? `${att.url}&download=1` : `${att.url}?download=1`
                    );
                    onPreviewPdf?.(raw, att.name, dl);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] hover:bg-white/10 transition-colors cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <FileText className="w-3.5 h-3.5 text-red-400" />
                  <span className="truncate max-w-[180px]">{att.name}</span>
                </button>
              ) : (
                <span
                  key={att.path}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <FileText className="w-3.5 h-3.5 text-blue-400" />
                  <span className="truncate max-w-[180px]">{att.name}</span>
                </span>
              )
            )}
          </div>
        )}
        {msg.midRun && (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: "rgba(56, 189, 248, 0.14)",
              border: "1px solid rgba(56, 189, 248, 0.3)",
              color: "#38bdf8",
            }}
          >
            <span>途中补充</span>
          </span>
        )}
        <div
          className="max-w-[86%] sm:max-w-[78%] min-w-0 rounded-2xl rounded-br-md px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          style={{
            backgroundColor: "var(--bg-surface-2)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {msg.content}
        </div>
        {msg.content && (
          <div className="flex items-center gap-1 opacity-75 sm:opacity-50 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() => onEditMessage(msg.content, isLatestUserTurn)}
              title={
                isLatestUserTurn
                  ? "停止当前执行并将消息放回输入框修改"
                  : "将此消息放回输入框修改并重发"
              }
              className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] hover:bg-white/10 transition-colors cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <Pencil className="w-3 h-3" />
              <span>{isLatestUserTurn ? "停止并修改" : "修改重发"}</span>
            </button>
            <button
              type="button"
              onClick={() => onCopyMessage(msg.id, msg.content)}
              title="复制消息内容"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] hover:bg-white/10 transition-colors cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              {isCopied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span className="text-emerald-400">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    );
  }

  const msgEngine = (msg.engine || selectedEngine) as EngineId;
  const running = msg.status === "running" || msg.status === "queued";

  return (
    <div className="flex flex-col gap-2 min-w-0">
      <div className="flex items-center flex-wrap gap-2">
        <EnginePill engine={msgEngine} />
        {msg.model && (
          <span
            className="rounded-md px-1.5 py-0.5 text-[10.5px] font-mono"
            style={{
              backgroundColor: "var(--bg-surface-2)",
              color: "var(--text-muted)",
            }}
          >
            {msg.model}
            {msg.effort ? ` · ${msg.effort}` : ""}
          </span>
        )}
        {msg.status === "queued" && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-amber-400">
            <Clock className="w-3 h-3 animate-pulse" />
            <span>Claude 单并发排队等待中...</span>
          </span>
        )}
        {msg.status === "running" && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-blue-400">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span className="sm:hidden">执行中</span>
            <span className="hidden sm:inline">后台执行中</span>
          </span>
        )}
        {canStop && (
          <button
            type="button"
            onClick={onStop}
            title="停止当前执行"
            className="hidden sm:inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 transition-colors cursor-pointer"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
            <span>停止</span>
          </button>
        )}
        {msg.status === "aborted" && (
          <span className="text-[11.5px] text-amber-400">已手动停止</span>
        )}
        {msg.usage && (
          <span className="text-[11px] font-mono" style={{ color: "var(--text-muted)" }}>
            {msg.usage.durationMs ? `${(msg.usage.durationMs / 1000).toFixed(1)}s` : ""}
            {msg.usage.outputTokens ? ` · ${msg.usage.outputTokens} tok` : ""}
          </span>
        )}
      </div>

      {msg.thinking && <ThinkingCard thinking={msg.thinking} isRunning={running} />}

      {msg.tools && msg.tools.length > 0 && (
        <ToolStepsGroup tools={msg.tools} isRunning={running} />
      )}

      {msg.content ? (
        <MarkdownView
          content={msg.content}
          projectPath={selectedProjectPath}
          onOpenWorkspaceFile={onOpenWorkspaceFile}
          onPreviewImage={onPreviewImage}
          onPreviewPdf={onPreviewPdf}
          onDownloadFile={onDownloadFile}
        />
      ) : running ? (
        <div className="flex items-center gap-1.5 py-2" style={{ color: "var(--text-muted)" }}>
          <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" />
          <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce [animation-delay:120ms]" />
          <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce [animation-delay:240ms]" />
        </div>
      ) : null}

      {msg.error && (
        <div className="rounded-xl px-3.5 py-2.5 text-[12.5px] bg-red-500/10 border border-red-500/25 text-red-400 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="whitespace-pre-wrap break-all">{msg.error}</span>
        </div>
      )}
    </div>
  );
});

export function ChatCanvas({
  threadId,
  threadTitle,
  projects,
  selectedProjectPath,
  projectName,
  messages,
  selectedEngine,
  availableModels,
  selectedModel,
  selectedEffort,
  mode,
  isStreaming,
  canSteer = false,
  steeringBusy = false,
  activeRunEngine,
  uploading,
  pendingAttachments,
  onSelectProject,
  onCreateProject,
  onCreateWorktree,
  onSelectEngine,
  onSelectModel,
  onSelectEffort,
  onChangeMode,
  onSend,
  onStop,
  onUploadFiles,
  onRemoveAttachment,
  onOpenWorkspaceFile,
  onPreviewImage,
  onPreviewPdf,
  onDownloadFile,
}: ChatCanvasProps) {
  const [input, setInput] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [folderErr, setFolderErr] = useState<string | null>(null);
  const [creatingWt, setCreatingWt] = useState(false);
  const [wtBranch, setWtBranch] = useState("");
  const [wtErr, setWtErr] = useState<string | null>(null);
  const [wtBusy, setWtBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(24);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);
  const lastThreadIdRef = useRef<string | null>(null);
  const lastMessageCountRef = useRef<number>(0);
  const userScrolledUpRef = useRef<boolean>(false);
  const isStreamingRef = useRef<boolean>(isStreaming);
  const onStopRef = useRef(onStop);
  const openWorkspaceFileRef = useRef(onOpenWorkspaceFile);
  isStreamingRef.current = isStreaming;
  onStopRef.current = onStop;
  openWorkspaceFileRef.current = onOpenWorkspaceFile;

  const handleCanvasScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    userScrolledUpRef.current = distFromBottom > 120;
  }, []);

  const handleStopStable = useCallback(() => {
    onStopRef.current();
  }, []);

  const handleOpenWorkspaceFileStable = useCallback((absPath: string, isDir: boolean) => {
    openWorkspaceFileRef.current?.(absPath, isDir);
  }, []);

  const selectedProjObj = useMemo(
    () => projects.find((p) => p.path === selectedProjectPath),
    [projects, selectedProjectPath]
  );

  const selectedModelObj = useMemo(
    () => availableModels.find((m) => m.id === selectedModel) || availableModels[0],
    [availableModels, selectedModel]
  );

  // Split AGY/Gemini combined model IDs (e.g. gemini-4-neon-xhigh) into clean Model + Intensity selectors
  const agyGroups = useMemo(
    () => (selectedEngine === "agy" ? groupAgyModels(availableModels) : []),
    [selectedEngine, availableModels]
  );
  const agySelection = useMemo(
    () => (selectedEngine === "agy" ? resolveAgySelection(agyGroups, selectedModel) : { group: undefined, tier: undefined }),
    [selectedEngine, agyGroups, selectedModel]
  );

  const filteredProjects = useMemo(() => {
    const q = projectQuery.trim().toLowerCase();
    const sorted = [...projects].sort((a, b) => {
      if (a.isRoot !== b.isRoot) return a.isRoot ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    if (!q) return sorted;
    return sorted.filter(
      (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)
    );
  }, [projects, projectQuery]);

  const voiceSupported =
    typeof window !== "undefined" &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggleVoice = () => {
    if (!voiceSupported) return;
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = "zh-CN";
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (event: any) => {
      let spoken = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          spoken += event.results[i][0].transcript;
        }
      }
      if (spoken.trim()) {
        setInput((prev) => (prev ? `${prev} ${spoken.trim()}` : spoken.trim()));
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  const handleCreateWt = async (e: React.FormEvent) => {
    e.preventDefault();
    const b = wtBranch.trim();
    if (!b || !selectedProjectPath) return;
    setWtBusy(true);
    setWtErr(null);
    try {
      await onCreateWorktree(selectedProjectPath, b);
      setWtBranch("");
      setCreatingWt(false);
      textareaRef.current?.focus();
    } catch (err) {
      setWtErr(err instanceof Error ? err.message : "创建 Worktree 失败");
    } finally {
      setWtBusy(false);
    }
  };

  const orderedProjects = useMemo(() => {
    return [...projects].sort((a, b) => {
      if (a.isRoot !== b.isRoot) return a.isRoot ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }, [projects]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const currentId = threadId || null;
    const threadSwitched = currentId !== lastThreadIdRef.current;
    const countIncreased = messages.length > lastMessageCountRef.current;

    if (threadSwitched) {
      lastThreadIdRef.current = currentId;
      lastMessageCountRef.current = messages.length;
      userScrolledUpRef.current = false;
      setVisibleCount(24);
      if (messages.length > 0) {
        const snap = () => {
          if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          }
        };
        snap();
        const raf = window.requestAnimationFrame(snap);
        const t1 = window.setTimeout(snap, 120);
        const t2 = window.setTimeout(snap, 320);
        return () => {
          window.cancelAnimationFrame(raf);
          window.clearTimeout(t1);
          window.clearTimeout(t2);
        };
      }
      return;
    }

    lastMessageCountRef.current = messages.length;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (!userScrolledUpRef.current && (nearBottom || isStreaming || countIncreased)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [threadId, messages, isStreaming]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
  }, [input]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed && pendingAttachments.length === 0) return;
    if (isStreaming && (!canSteer || steeringBusy)) return;
    userScrolledUpRef.current = false;
    onSend(trimmed || "请查看我上传的附件并帮我分析。");
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      onUploadFiles(items);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    setFolderErr(null);
    try {
      await onCreateProject(name);
      setNewFolderName("");
      setCreatingFolder(false);
      textareaRef.current?.focus();
    } catch (err) {
      setFolderErr(err instanceof Error ? err.message : "创建失败");
    }
  };

  const handleEditMessage = useCallback((content: string, stopFirst = false) => {
    if (stopFirst && isStreamingRef.current) {
      onStopRef.current();
    }
    setInput(content);
    window.setTimeout(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(content.length, content.length);
    }, 20);
  }, []);

  const handleCopyMessage = useCallback(async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(id);
      window.setTimeout(() => {
        setCopiedMsgId((cur) => (cur === id ? null : cur));
      }, 1500);
    } catch {
      // ignore
    }
  }, []);

  const hiddenCount = Math.max(0, messages.length - visibleCount);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [messages, hiddenCount]
  );

  const handleLoadEarlier = useCallback(() => {
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight || 0;
    const prevTop = el?.scrollTop || 0;
    setVisibleCount((c) => c + 30);
    window.requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = prevTop + (scrollRef.current.scrollHeight - prevHeight);
      }
    });
  }, []);

  const meta = ENGINE_META[selectedEngine];
  const isAssistantEmpty =
    messages.length === 0 && Boolean(threadTitle && threadTitle.includes("个人助理"));

  return (
    <div
      className="flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="absolute inset-3 z-30 rounded-2xl border-2 border-dashed border-blue-400 bg-blue-500/10 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="text-[15px] font-medium text-blue-300">松手即可上传图片 / 论文 PDF 到当前项目</div>
        </div>
      )}

      {/* Scrollable Message Canvas */}
      <div
        ref={scrollRef}
        onScroll={handleCanvasScroll}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-x-none overscroll-y-contain touch-pan-y px-3 sm:px-6 py-5"
      >
        <div className="max-w-[820px] w-full min-w-0 mx-auto space-y-6 overflow-x-clip">
          {messages.length === 0 ? (
            isAssistantEmpty ? (
              <div className="min-h-[58vh] flex flex-col items-center justify-center py-8 px-3">
                <div className="w-15 h-15 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center mb-4">
                  <Sparkles className="w-7 h-7" />
                </div>
                <h2 className="text-[22px] sm:text-[23px] font-semibold tracking-tight text-center">
                  个人事务助理已就绪
                </h2>
                <p className="text-[14px] sm:text-[13px] mt-2 text-center max-w-[440px]" style={{ color: "var(--text-muted)" }}>
                  直接用自然语言交代日程、截稿日期或修改提醒时间；所有数据写入共享事务表，AGY / Codex / Claude 随时切换共用。
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2 max-w-[540px]">
                  {[
                    "15天后需要注册ACL，提前一天提醒我",
                    "把每天提醒改到早上 8:30，晚上改到 22:00",
                    "今天要完成论文消融实验，高优先级",
                    "看看我现在的全部待办",
                  ].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => {
                        setInput(sample);
                        textareaRef.current?.focus();
                      }}
                      className="rounded-2xl px-3.5 py-2 text-[13.5px] sm:text-[12.5px] text-left hover:bg-white/10 active:scale-[0.98] transition-all cursor-pointer"
                      style={{
                        backgroundColor: "var(--bg-surface-2)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
            <div className="min-h-[58vh] flex flex-col items-center justify-center py-8 px-2">
              <div
                className="w-15 h-15 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center mb-4 shadow-sm"
                style={{
                  backgroundColor: meta.bgSoft,
                  border: `1px solid ${meta.borderSoft}`,
                }}
              >
                <EngineIcon engine={selectedEngine} className="w-7 h-7" />
              </div>

              <h2 className="text-[22px] sm:text-[23px] font-semibold tracking-tight text-center">
                有什么科研任务需要推进？
              </h2>

              {/* Current Directory Pill */}
              <div
                className="mt-3 inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[13.5px] sm:text-[13px] max-w-full"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {selectedProjObj?.isGit ? (
                  <FolderGit2 className="w-4 h-4 text-blue-400 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 opacity-75 shrink-0" />
                )}
                <span className="font-medium truncate" style={{ color: "var(--text-primary)" }}>
                  {selectedProjObj?.isRoot ? `${projectName}（根目录）` : projectName}
                </span>
              </div>

              {/* Clean Minimalist Actions: Switch Project / New Folder / Worktree */}
              <div className="mt-4 flex items-center justify-center flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setProjectPickerOpen(true);
                    setProjectQuery("");
                    setCreatingFolder(false);
                    setCreatingWt(false);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[14px] sm:text-[13px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-strong)",
                    color: "var(--text-primary)",
                  }}
                >
                  <FolderOpen className="w-4 h-4 text-blue-400" />
                  <span>切换项目</span>
                  <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCreatingFolder((v) => !v);
                    setCreatingWt(false);
                    setFolderErr(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[14px] sm:text-[13px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <FolderPlus className="w-4 h-4" />
                  <span>新建项目</span>
                </button>

                {selectedProjObj?.isGit && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingWt((v) => !v);
                      setCreatingFolder(false);
                      setWtErr(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[14px] sm:text-[13px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      border: "1px solid rgba(16, 185, 129, 0.3)",
                      color: "#34d399",
                    }}
                    title="在独立 Git Worktree 分支中并行开发，互不覆盖代码"
                  >
                    <GitBranchPlus className="w-4 h-4" />
                    <span>并行 Worktree</span>
                  </button>
                )}
              </div>

              {/* Inline Create Folder / Create Worktree Forms */}
              {(creatingFolder || (creatingWt && selectedProjObj?.isGit)) && (
                <div className="w-full max-w-[440px] mt-4">
                  {creatingFolder && (
                    <form
                      onSubmit={handleCreateFolder}
                      className="rounded-2xl p-3.5 space-y-2.5 shadow-sm"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid var(--border-strong)",
                      }}
                    >
                      <div className="text-[12.5px] font-medium" style={{ color: "var(--text-secondary)" }}>
                        在工作区根目录下新建项目文件夹
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          placeholder="输入项目名，如 acl-2027"
                          className="flex-1 min-w-0 rounded-xl px-3 py-2 text-[15px] sm:text-[14px] outline-none"
                          style={{
                            backgroundColor: "var(--bg-surface-2)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        />
                        <button
                          type="submit"
                          className="rounded-xl px-4 py-2 text-[13.5px] font-medium bg-blue-600 hover:bg-blue-500 text-white cursor-pointer shrink-0"
                        >
                          创建
                        </button>
                      </div>
                      {folderErr && <div className="text-[12px] text-red-400">{folderErr}</div>}
                    </form>
                  )}

                  {creatingWt && selectedProjObj?.isGit && (
                    <form
                      onSubmit={handleCreateWt}
                      className="rounded-2xl p-3.5 space-y-2.5 shadow-sm"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        border: "1px solid rgba(16,163,127,0.4)",
                      }}
                    >
                      <div className="text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
                        基于 <strong>{selectedProjObj.name}</strong> 创建独立 Git Worktree 分支
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={wtBranch}
                          onChange={(e) => setWtBranch(e.target.value)}
                          placeholder="分支名，如 exp-ablation"
                          className="flex-1 min-w-0 rounded-xl px-3 py-2 text-[15px] sm:text-[14px] font-mono outline-none"
                          style={{
                            backgroundColor: "var(--bg-surface-2)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        />
                        <button
                          type="submit"
                          disabled={wtBusy}
                          className="rounded-xl px-4 py-2 text-[13.5px] font-medium bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {wtBusy ? "创建中..." : "创建"}
                        </button>
                      </div>
                      {wtErr && <div className="text-[12px] text-red-400">{wtErr}</div>}
                    </form>
                  )}
                </div>
              )}
            </div>
            )
          ) : (
            <>
              {hiddenCount > 0 && (
                <div className="flex justify-center pt-1 pb-2">
                  <button
                    type="button"
                    onClick={handleLoadEarlier}
                    className="inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
                    style={{
                      backgroundColor: "var(--bg-surface-2)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span>加载更早的 {Math.min(30, hiddenCount)} 条消息（还有 {hiddenCount} 条）</span>
                  </button>
                </div>
              )}
              {visibleMessages.map((msg, localIdx) => {
                const msgIdx = hiddenCount + localIdx;
                const isLatestUserTurn =
                  msg.role === "user" && msgIdx >= messages.length - 2 && isStreaming;
                const isRunningRow =
                  msg.role === "assistant" &&
                  (msg.status === "running" || msg.status === "queued");
                const canStop = isRunningRow && isStreaming;
                return (
                  <div key={msg.id} className={isRunningRow ? "min-w-0" : "rs-msg-item min-w-0"}>
                    <MessageRow
                      msg={msg}
                      selectedEngine={selectedEngine}
                      selectedProjectPath={selectedProjectPath}
                      isLatestUserTurn={isLatestUserTurn}
                      canStop={canStop}
                      isCopied={copiedMsgId === msg.id}
                      onEditMessage={handleEditMessage}
                      onCopyMessage={handleCopyMessage}
                      onStop={handleStopStable}
                      onOpenWorkspaceFile={
                        onOpenWorkspaceFile ? handleOpenWorkspaceFileStable : undefined
                      }
                      onPreviewImage={onPreviewImage}
                      onPreviewPdf={onPreviewPdf}
                      onDownloadFile={onDownloadFile}
                    />
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>

      {/* Floating Composer */}
      <div className="shrink-0 px-3 sm:px-6 pb-3 sm:pb-4 pt-1 pb-safe overflow-x-hidden">
        <div
          className="max-w-[820px] w-full min-w-0 mx-auto rounded-2xl shadow-lg transition-all overflow-hidden"
          style={{
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-strong)",
          }}
        >
          {pendingAttachments.length > 0 && (
            <div className="px-3 pt-2.5 flex flex-wrap gap-2">
              {pendingAttachments.map((att) => (
                <div
                  key={att.path}
                  className="inline-flex items-center gap-1.5 rounded-lg pl-2 pr-1 py-1 text-[11.5px]"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {att.mimeType.startsWith("image/") ? (
                    <img
                      src={withAuthUrl(att.url)}
                      alt={att.name}
                      className="w-5 h-5 rounded object-cover"
                    />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-blue-400" />
                  )}
                  <span className="max-w-[140px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.path)}
                    className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {isStreaming && canSteer && (
            <div
              className="px-3.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px]"
              style={{
                backgroundColor: "rgba(16, 185, 129, 0.08)",
                borderBottom: "1px solid rgba(16, 185, 129, 0.2)",
                color: "var(--text-secondary)",
              }}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="truncate">
                  {ENGINE_META[activeRunEngine || selectedEngine].label} 正在执行 · 可直接发送消息途中补充或纠偏
                </span>
              </span>
              <span className="hidden sm:inline text-[10.5px] shrink-0" style={{ color: "var(--text-muted)" }}>
                原生实时注入
              </span>
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isStreaming && canSteer
                ? `任务运行中，直接输入补充指令或纠偏（Enter 发送给正在执行的 ${ENGINE_META[activeRunEngine || selectedEngine].shortLabel}）...`
                : `在项目「${projectName}」中向 ${meta.label} 发送指令...`
            }
            className="w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[16px] sm:text-[14px] leading-relaxed outline-none"
            style={{ color: "var(--text-primary)" }}
          />

          <div className="px-2.5 pb-2.5 pt-1 space-y-2 sm:space-y-0 sm:flex sm:items-end sm:justify-between sm:gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  onUploadFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            {/* Row 1 on mobile (Attachment + Voice + Engine + Auto), merged into single left wrap on desktop */}
            <div className="flex items-center justify-between gap-1 sm:gap-1.5 min-w-0 sm:justify-start sm:flex-wrap sm:flex-1">
              <div className="flex items-center gap-0.5 sm:gap-1.5 min-w-0">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传图片或论文 PDF"
                  className="p-1.5 sm:p-2 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer disabled:opacity-40 shrink-0"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {uploading ? (
                    <Loader2 className="w-5 h-5 sm:w-4 sm:h-4 animate-spin" />
                  ) : (
                    <Paperclip className="w-5 h-5 sm:w-4 sm:h-4" />
                  )}
                </button>

                {voiceSupported && (
                  <button
                    type="button"
                    onClick={toggleVoice}
                    title={listening ? "点击停止语音输入" : "语音输入（支持中英文）"}
                    className={`p-1.5 sm:p-2 rounded-xl active:scale-95 transition-all cursor-pointer shrink-0 ${
                      listening
                        ? "bg-red-500/20 text-red-400 animate-pulse"
                        : "hover:bg-white/10"
                    }`}
                    style={listening ? undefined : { color: "var(--text-secondary)" }}
                  >
                    {listening ? (
                      <MicOff className="w-5 h-5 sm:w-4 sm:h-4" />
                    ) : (
                      <Mic className="w-5 h-5 sm:w-4 sm:h-4" />
                    )}
                  </button>
                )}

                <div
                  className="inline-flex items-center rounded-xl p-0.5 gap-0.5 shrink-0"
                  style={{
                    backgroundColor: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {(["agy", "codex", "claude"] as EngineId[]).map((eng) => {
                    const active = eng === selectedEngine;
                    return (
                      <button
                        key={eng}
                        type="button"
                        onClick={() => onSelectEngine(eng)}
                        className="inline-flex items-center gap-1 rounded-lg px-1.5 sm:px-2 py-1 text-[11.5px] font-medium transition-all cursor-pointer"
                        style={{
                          backgroundColor: active ? "var(--bg-surface)" : "transparent",
                          color: active ? "var(--text-primary)" : "var(--text-muted)",
                        }}
                      >
                        <EngineIcon engine={eng} className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                        <span>{ENGINE_META[eng].shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Desktop inline model/intensity selectors */}
              <div className="hidden sm:flex items-center gap-1.5">
                {selectedEngine === "agy" && agyGroups.length > 0 ? (
                  <>
                    <select
                      value={agySelection.group?.baseId || ""}
                      onChange={(e) => {
                        const nextId = pickAgyModelId(
                          agyGroups,
                          e.target.value,
                          agySelection.tier?.level
                        );
                        if (nextId) onSelectModel(nextId);
                      }}
                      title="选择模型"
                      className="rounded-xl px-2 py-1 text-[11.5px] font-medium outline-none max-w-[185px] truncate cursor-pointer"
                      style={{
                        backgroundColor: "var(--bg-surface-2)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {agyGroups.map((g) => (
                        <option key={g.baseId} value={g.baseId}>
                          {g.baseLabel}
                        </option>
                      ))}
                    </select>

                    {agySelection.group && agySelection.group.tiers.length > 0 && (
                      <select
                        value={agySelection.tier?.modelId || ""}
                        onChange={(e) => onSelectModel(e.target.value)}
                        title="思考推理强度"
                        className="rounded-xl px-2 py-1 text-[11.5px] font-mono outline-none cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {agySelection.group.tiers.map((t) => (
                          <option key={t.modelId} value={t.modelId}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                ) : (
                  <>
                    {availableModels.length > 0 && (
                      <select
                        value={selectedModelObj?.id || ""}
                        onChange={(e) => onSelectModel(e.target.value)}
                        title="选择模型"
                        className="rounded-xl px-2 py-1 text-[11.5px] font-medium outline-none max-w-[205px] truncate cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {availableModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}

                    {selectedModelObj?.efforts && selectedModelObj.efforts.length > 0 && (
                      <select
                        value={selectedEffort}
                        onChange={(e) => onSelectEffort(e.target.value)}
                        title="推理思考强度 (Reasoning Effort)"
                        className="rounded-xl px-2 py-1 text-[11.5px] font-mono outline-none cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        <option value="">默认强度</option>
                        {selectedModelObj.efforts.map((ef) => (
                          <option key={ef} value={ef}>
                            {ef}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => onChangeMode(mode === "auto" ? "plan" : "auto")}
                title={mode === "auto" ? "Auto 模式：允许 AI 修改文件与运行命令" : "Plan 模式：只读规划不改文件"}
                className="rounded-xl px-2.5 py-1.5 sm:py-1 text-[12px] sm:text-[11.5px] font-medium transition-colors cursor-pointer shrink-0"
                style={{
                  backgroundColor:
                    mode === "plan" ? "rgba(168, 85, 247, 0.14)" : "var(--bg-surface-2)",
                  border:
                    mode === "plan"
                      ? "1px solid rgba(168, 85, 247, 0.35)"
                      : "1px solid var(--border-subtle)",
                  color: mode === "plan" ? "#c084fc" : "var(--text-secondary)",
                }}
              >
                {mode === "auto" ? "Auto" : "Plan"}
              </button>
            </div>

            {/* Row 2 on mobile (Model + Intensity on left, Send/Stop on right); on desktop just Send/Stop */}
            <div className="flex items-center justify-between gap-2 sm:shrink-0">
              <div className="flex sm:hidden items-center gap-1.5 min-w-0 flex-1">
                {selectedEngine === "agy" && agyGroups.length > 0 ? (
                  <>
                    <select
                      value={agySelection.group?.baseId || ""}
                      onChange={(e) => {
                        const nextId = pickAgyModelId(
                          agyGroups,
                          e.target.value,
                          agySelection.tier?.level
                        );
                        if (nextId) onSelectModel(nextId);
                      }}
                      title="选择模型"
                      className="rounded-xl px-2.5 py-1.5 text-[13px] font-medium outline-none min-w-0 flex-1 truncate cursor-pointer"
                      style={{
                        backgroundColor: "var(--bg-surface-2)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {agyGroups.map((g) => (
                        <option key={g.baseId} value={g.baseId}>
                          {g.baseLabel}
                        </option>
                      ))}
                    </select>

                    {agySelection.group && agySelection.group.tiers.length > 0 && (
                      <select
                        value={agySelection.tier?.modelId || ""}
                        onChange={(e) => onSelectModel(e.target.value)}
                        title="思考推理强度"
                        className="rounded-xl px-2.5 py-1.5 text-[13px] font-mono outline-none shrink-0 cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {agySelection.group.tiers.map((t) => (
                          <option key={t.modelId} value={t.modelId}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                ) : (
                  <>
                    {availableModels.length > 0 && (
                      <select
                        value={selectedModelObj?.id || ""}
                        onChange={(e) => onSelectModel(e.target.value)}
                        title="选择模型"
                        className="rounded-xl px-2.5 py-1.5 text-[13px] font-medium outline-none min-w-0 flex-1 truncate cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {availableModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}

                    {selectedModelObj?.efforts && selectedModelObj.efforts.length > 0 && (
                      <select
                        value={selectedEffort}
                        onChange={(e) => onSelectEffort(e.target.value)}
                        title="推理思考强度"
                        className="rounded-xl px-2.5 py-1.5 text-[13px] font-mono outline-none shrink-0 cursor-pointer"
                        style={{
                          backgroundColor: "var(--bg-surface-2)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        <option value="">默认强度</option>
                        {selectedModelObj.efforts.map((ef) => (
                          <option key={ef} value={ef}>
                            {ef}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </div>

              {isStreaming ? (
                <div className="shrink-0 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onStop}
                    title="停止当前执行"
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3 sm:px-2.5 py-1.5 text-[13px] sm:text-[12px] font-medium bg-red-500/90 hover:bg-red-500 active:scale-95 text-white transition-all cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5 sm:w-3 sm:h-3 fill-current" />
                    <span>停止</span>
                  </button>
                  {canSteer && (
                    <button
                      type="button"
                      onClick={submit}
                      disabled={steeringBusy || (!input.trim() && pendingAttachments.length === 0)}
                      title="在不中断当前任务的前提下，实时向运行中的 CLI 发送补充指令"
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3.5 sm:px-3 py-1.5 text-[13.5px] sm:text-[12.5px] font-medium bg-emerald-600 hover:bg-emerald-500 active:scale-95 disabled:opacity-35 text-white transition-all cursor-pointer"
                    >
                      {steeringBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>插话</span>
                    </button>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={submit}
                  disabled={!input.trim() && pendingAttachments.length === 0}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-xl px-4 sm:px-3.5 py-1.5 text-[13.5px] sm:text-[12.5px] font-medium bg-blue-600 hover:bg-blue-500 active:scale-95 disabled:opacity-35 text-white transition-all cursor-pointer"
                >
                  <Send className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                  <span>发送</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Native iOS Bottom Sheet / Desktop Modal: Project Folder Switcher */}
      <div
        className={`fixed inset-0 z-50 overflow-hidden flex items-end sm:items-center justify-center transition-opacity duration-250 rs-drawer-ease ${
          projectPickerOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      >
        <div
          className="absolute inset-0 bg-black/55 backdrop-blur-xs"
          onClick={() => setProjectPickerOpen(false)}
        />
        <div
          className={`relative w-full sm:max-w-[480px] max-h-[82vh] sm:max-h-[72vh] rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden shadow-2xl pb-safe transition-transform duration-300 rs-drawer-ease ${
            projectPickerOpen ? "translate-y-0 sm:scale-100" : "translate-y-full sm:translate-y-4 sm:scale-95"
          }`}
          style={{
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-strong)",
          }}
        >
          {/* Mobile grab handle */}
          <div className="sm:hidden flex justify-center pt-2.5 pb-1">
            <div className="w-10 h-1 rounded-full bg-slate-500/40" />
          </div>

          <div
            className="px-4 py-3 flex items-center justify-between gap-2"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            <div className="flex items-center gap-2 font-semibold text-[16px] sm:text-[15px]">
              <FolderOpen className="w-5 h-5 text-blue-400" />
              <span>选择项目文件夹</span>
            </div>
            <button
              type="button"
              onClick={() => setProjectPickerOpen(false)}
              className="p-2 rounded-xl hover:bg-white/10 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="px-4 pt-3 pb-2">
            <div className="relative">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={projectQuery}
                onChange={(e) => setProjectQuery(e.target.value)}
                placeholder="筛选项目文件夹..."
                className="w-full rounded-xl pl-9 pr-3 py-2.5 text-[15px] sm:text-[13.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-surface-2)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-4 space-y-1.5">
            {filteredProjects.map((proj) => {
              const selected = proj.path === selectedProjectPath;
              return (
                <button
                  key={proj.path}
                  type="button"
                  onClick={() => {
                    onSelectProject(proj.path);
                    setProjectPickerOpen(false);
                    textareaRef.current?.focus();
                  }}
                  className="w-full rounded-2xl px-3.5 py-3 text-left flex items-center gap-3 transition-colors cursor-pointer"
                  style={{
                    backgroundColor: selected ? "rgba(59,130,246,0.12)" : "var(--bg-surface-2)",
                    border: selected ? "1px solid rgba(59,130,246,0.45)" : "1px solid transparent",
                  }}
                >
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: selected ? "rgba(59,130,246,0.18)" : "var(--bg-surface)",
                    }}
                  >
                    {proj.isGit ? (
                      <FolderGit2 className="w-5 h-5 text-blue-400" />
                    ) : (
                      <Folder className="w-5 h-5 opacity-80" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] sm:text-[14px] font-semibold truncate">
                      {proj.isRoot ? `${proj.name}（根目录）` : proj.name}
                    </div>
                    <div className="text-[12px] font-mono truncate mt-0.5" style={{ color: "var(--text-muted)" }}>
                      {proj.path}
                    </div>
                  </div>
                  {selected && <Check className="w-5 h-5 text-blue-400 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
