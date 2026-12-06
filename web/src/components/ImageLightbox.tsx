import React, { useEffect, useRef, useState } from "react";
import { Download, Loader2, Share, X, ZoomIn, ZoomOut } from "lucide-react";
import { isIOSDevice, safeDownloadFile } from "../lib/download";

interface ImageLightboxProps {
  url: string;
  downloadUrl: string;
  name: string;
  onClose: () => void;
  onNeedTapShare?: (file: File) => void;
}

export function ImageLightbox({
  url,
  downloadUrl,
  name,
  onClose,
  onNeedTapShare,
}: ImageLightboxProps) {
  const [zoomed, setZoomed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const cachedFileRef = useRef<File | null>(null);
  const ios = isIOSDevice();

  // Escape key closes lightbox on desktop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Pre-fetch image into a File so iOS "保存" triggers native Share Sheet synchronously at 0ms
  useEffect(() => {
    let alive = true;
    cachedFileRef.current = null;
    if (!ios) return;
    fetch(url, { credentials: "include" })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!alive || !blob) return;
        cachedFileRef.current = new File([blob], name, {
          type: blob.type || "image/png",
        });
      })
      .catch(() => {
        // fallback handled on tap
      });
    return () => {
      alive = false;
    };
  }, [url, name, ios]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await safeDownloadFile(downloadUrl, name, {
        cachedFile: cachedFileRef.current,
        onNeedTapShare,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/94 backdrop-blur-md flex flex-col overflow-hidden overscroll-none"
      role="dialog"
      aria-modal="true"
      aria-label={name}
    >
      {/* Top Toolbar (clears iOS Dynamic Island / status bar via pt-safe) */}
      <div
        className="shrink-0 pt-safe bg-black/75 border-b border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-[52px] px-3 sm:px-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[14px] font-medium bg-white/15 hover:bg-white/25 active:scale-95 text-white transition-all cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
            <span>关闭</span>
          </button>

          <div className="min-w-0 flex-1 text-center px-2">
            <div className="text-[13px] font-mono text-white/85 truncate">{name}</div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              title={zoomed ? "还原适应屏幕" : "放大查看细节"}
              className="p-2 rounded-xl bg-white/12 hover:bg-white/22 active:scale-95 text-white transition-all cursor-pointer"
            >
              {zoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13.5px] font-medium bg-blue-600 hover:bg-blue-500 active:scale-95 text-white transition-all cursor-pointer disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : ios ? (
                <Share className="w-4 h-4" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>{ios ? "保存" : "下载"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Image Canvas */}
      <div
        className={`flex-1 min-h-0 flex items-center justify-center p-3 sm:p-6 ${
          zoomed ? "overflow-auto touch-pan-x touch-pan-y" : "overflow-hidden"
        }`}
        onClick={() => {
          if (!zoomed) onClose();
        }}
      >
        {loading && !failed && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
          </div>
        )}

        {failed ? (
          <div
            className="rounded-2xl px-5 py-4 bg-white/10 text-center space-y-3 max-w-[320px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[14px] text-white/90">图片加载失败或文件不存在</div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-4 py-2 text-[13px] font-medium bg-white/20 text-white cursor-pointer"
            >
              返回对话
            </button>
          </div>
        ) : (
          <img
            src={url}
            alt={name}
            onLoad={() => setLoading(false)}
            onError={() => {
              setLoading(false);
              setFailed(true);
            }}
            onClick={(e) => {
              e.stopPropagation();
              setZoomed((z) => !z);
            }}
            className={
              zoomed
                ? "max-w-none w-[190%] sm:w-[150%] rounded-lg shadow-2xl cursor-zoom-out select-none"
                : "max-w-full max-h-full object-contain rounded-lg shadow-2xl cursor-zoom-in select-none"
            }
            style={{ backgroundColor: "rgba(255,255,255,0.03)" }}
          />
        )}
      </div>

      {/* Bottom Mobile Hint */}
      <div className="sm:hidden shrink-0 pb-safe px-4 py-2.5 text-center text-[11.5px] text-white/55 bg-black/70 border-t border-white/10">
        长按图片可直接存入相册 · 轻点图片放大 · 点左上角「关闭」返回
      </div>
    </div>
  );
}
