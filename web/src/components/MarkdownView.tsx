import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy, Download, FileText, Folder, Image as ImageIcon } from "lucide-react";
import { withAuthUrl } from "../api";

interface MarkdownViewProps {
  content: string;
  projectPath?: string;
  onOpenWorkspaceFile?: (absPath: string, isDir: boolean) => void;
  onPreviewImage?: (url: string, name: string, downloadUrl: string) => void;
  onPreviewPdf?: (url: string, name: string, downloadUrl: string) => void;
  onDownloadFile?: (downloadUrl: string, name: string) => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const DOWNLOAD_EXT_RE =
  /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|pt|pth|safetensors|ckpt|onnx|bin|npy|npz|parquet|xlsx|xls|docx|doc|pptx|ppt|mp4|mov|webm|mp3|wav)$/i;

function safeUrlTransform(url: string): string {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";
  // Allow http(s), mailto, tel, file:// (handled by our workspace resolver), anchors, and relative paths
  if (/^(https?:|mailto:|tel:|file:)/i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return ""; // block javascript:, vbscript:, data:, etc.
  return trimmed;
}

function normalizePosixPath(raw: string): string {
  const parts = raw.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return "/" + stack.join("/");
}

function resolveWorkspaceHref(
  href: string | undefined,
  projectPath?: string
): { absPath: string; isDir: boolean; filename: string } | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    /^(https?:|mailto:|tel:)/i.test(trimmed) ||
    trimmed.startsWith("/api/")
  ) {
    return null;
  }

  // Strip line-number fragments like #L10-L20 and query params
  const withoutHash = trimmed.split("#")[0].split("?")[0];
  if (!withoutHash) return null;

  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    // keep raw if malformed percent encoding
  }

  const isDir = decoded.endsWith("/");
  let resolved = "";

  if (/^file:\/\//i.test(decoded)) {
    resolved = decoded.replace(/^file:\/\//i, "");
    // Handle file://localhost/Users/...
    if (resolved.startsWith("localhost/")) resolved = resolved.slice("localhost".length);
    if (!resolved.startsWith("/")) resolved = "/" + resolved;
  } else if (decoded.startsWith("/")) {
    resolved = decoded;
  } else if (projectPath) {
    const base = projectPath.replace(/\/+$/, "");
    resolved = `${base}/${decoded}`;
  } else {
    return null;
  }

  const absPath = normalizePosixPath(resolved);
  const filename = absPath.split("/").filter(Boolean).pop() || absPath;
  return { absPath, isDir, filename };
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return extractText(props.children);
  }
  return "";
}

function CodeBlock({ className, children }: { className?: string; children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const match = /language-([\w-]+)/.exec(className || "");
  const lang = match?.[1] || "code";

  const onCopy = () => {
    const text = extractText(children).replace(/\n$/, "");
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div
      className="my-3 max-w-full min-w-0 overflow-hidden rounded-xl border"
      style={{
        backgroundColor: "var(--code-bg)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div
        className="flex items-center justify-between px-3.5 py-1.5 text-[11px] font-mono"
        style={{
          borderBottom: "1px solid rgba(255,255,255,0.07)",
          color: "#94a3b8",
        }}
      >
        <span className="uppercase tracking-wider">{lang}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-white/10 transition-colors text-slate-300 cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="m-0 max-w-full overflow-x-auto overscroll-x-contain touch-pan-x p-3.5 text-[12.5px] leading-[1.6] font-mono">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

export const MarkdownView = React.memo(function MarkdownView({
  content,
  projectPath,
  onOpenWorkspaceFile,
  onPreviewImage,
  onPreviewPdf,
  onDownloadFile,
}: MarkdownViewProps) {
  return (
    <div className="rs-prose w-full max-w-full min-w-0">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex, [rehypeHighlight, { ignoreMissing: true }]]}
        urlTransform={safeUrlTransform}
        components={{
          table({ children }) {
            return (
              <div className="my-3 w-full max-w-full overflow-x-auto overscroll-x-contain touch-pan-x">
                <table>{children}</table>
              </div>
            );
          },
          img({ src, alt }) {
            const localImg = resolveWorkspaceHref(src, projectPath);
            const rawUrl = localImg
              ? withAuthUrl(`/api/files/raw?path=${encodeURIComponent(localImg.absPath)}`)
              : src || "";
            const downloadUrl = localImg
              ? withAuthUrl(`/api/files/raw?path=${encodeURIComponent(localImg.absPath)}&download=1`)
              : rawUrl;
            const label = alt || localImg?.filename || "image";
            return (
              <img
                src={rawUrl}
                alt={label}
                onClick={() => {
                  if (rawUrl && onPreviewImage) onPreviewImage(rawUrl, localImg?.filename || label, downloadUrl);
                }}
                className="my-2 max-w-full max-h-[360px] rounded-xl border object-contain cursor-zoom-in"
                style={{ borderColor: "var(--border-subtle)" }}
              />
            );
          },
          pre({ children }) {
            const child = React.Children.only(children) as React.ReactElement<{
              className?: string;
              children?: React.ReactNode;
            }>;
            if (child && child.props) {
              return <CodeBlock className={child.props.className}>{child.props.children}</CodeBlock>;
            }
            return <pre>{children}</pre>;
          },
          a({ href, children }) {
            const localTarget = resolveWorkspaceHref(href, projectPath);
            if (localTarget) {
              const labelIsDir = extractText(children).trim().endsWith("/");
              const isDir = localTarget.isDir || labelIsDir;
              const rawUrl = withAuthUrl(
                `/api/files/raw?path=${encodeURIComponent(localTarget.absPath)}`
              );
              const downloadUrl = withAuthUrl(
                `/api/files/raw?path=${encodeURIComponent(localTarget.absPath)}&download=1`
              );
              const isImage = !isDir && IMAGE_EXT_RE.test(localTarget.filename);
              const isPdf = !isDir && PDF_EXT_RE.test(localTarget.filename);
              const isDownloadable = !isDir && DOWNLOAD_EXT_RE.test(localTarget.filename);

              if (isImage && onPreviewImage) {
                return (
                  <a
                    href="#preview-image"
                    title={`预览图片 ${localTarget.absPath}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onPreviewImage(rawUrl, localTarget.filename, downloadUrl);
                    }}
                    className="inline [overflow-wrap:anywhere] cursor-pointer"
                  >
                    <ImageIcon className="w-3.5 h-3.5 inline mr-1 align-[-2px]" />
                    <span>{children}</span>
                  </a>
                );
              }

              if (isPdf && onPreviewPdf) {
                return (
                  <a
                    href="#preview-pdf"
                    title={`全屏多页阅读 PDF ${localTarget.absPath}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onPreviewPdf(rawUrl, localTarget.filename, downloadUrl);
                    }}
                    className="inline [overflow-wrap:anywhere] cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 inline mr-1 align-[-2px]" />
                    <span>{children}</span>
                  </a>
                );
              }

              if (isDownloadable || (!isDir && !onOpenWorkspaceFile)) {
                return (
                  <a
                    href={downloadUrl}
                    download={localTarget.filename}
                    title={`点击下载 ${localTarget.absPath}`}
                    onClick={(e) => {
                      if (onDownloadFile) {
                        e.preventDefault();
                        onDownloadFile(downloadUrl, localTarget.filename);
                      }
                    }}
                    className="inline [overflow-wrap:anywhere] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 inline mr-1 align-[-2px]" />
                    <span>{children}</span>
                  </a>
                );
              }

              return (
                <a
                  href={isDir ? "#" : downloadUrl}
                  title={`在右侧文件面板打开 ${localTarget.absPath}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpenWorkspaceFile?.(localTarget.absPath, isDir);
                  }}
                  className="inline [overflow-wrap:anywhere] cursor-pointer"
                >
                  {isDir ? (
                    <Folder className="w-3.5 h-3.5 inline mr-1 align-[-2px]" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 inline mr-1 align-[-2px]" />
                  )}
                  <span>{children}</span>
                </a>
              );
            }

            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
