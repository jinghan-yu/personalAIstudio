import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, Loader2, RotateCcw, Share, X, ZoomIn, ZoomOut } from "lucide-react";
import { isIOSDevice, safeDownloadFile } from "../lib/download";

interface ImageLightboxProps {
  url: string;
  downloadUrl: string;
  name: string;
  onClose: () => void;
  onNeedTapShare?: (file: File) => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 5;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4, 5];

function clampScale(v: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(v * 1000) / 1000));
}

export function ImageLightbox({
  url,
  downloadUrl,
  name,
  onClose,
  onNeedTapShare,
}: ImageLightboxProps) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isInteracting, setIsInteracting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const cachedFileRef = useRef<File | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; baseX: number; baseY: number; moved: boolean }>({
    active: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
    moved: false,
  });
  const pinchRef = useRef<{ active: boolean; startDist: number; startScale: number; startMidX: number; startMidY: number; baseX: number; baseY: number }>({
    active: false,
    startDist: 0,
    startScale: 1,
    startMidX: 0,
    startMidY: 0,
    baseX: 0,
    baseY: 0,
  });
  const gestureBaseRef = useRef(1);
  const lastTapRef = useRef(0);
  const ios = isIOSDevice();

  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);
  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  const applyScale = useCallback((nextRaw: number) => {
    const next = clampScale(nextRaw);
    scaleRef.current = next;
    setScale(next);
    if (next <= 1) {
      offsetRef.current = { x: 0, y: 0 };
      setOffset({ x: 0, y: 0 });
    }
  }, []);

  const resetZoom = useCallback(() => {
    setIsInteracting(false);
    applyScale(1);
  }, [applyScale]);

  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      setIsInteracting(false);
      const cur = scaleRef.current;
      if (dir > 0) {
        const next = ZOOM_STEPS.find((s) => s > cur + 0.04) ?? MAX_SCALE;
        applyScale(next);
      } else {
        const prev = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.04) ?? MIN_SCALE;
        applyScale(prev);
      }
    },
    [applyScale]
  );

  // Keyboard shortcuts (intercept Cmd/Ctrl + +/-/0 so browser never zooms the whole app)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        stepZoom(1);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        stepZoom(-1);
      } else if (e.key === "0") {
        e.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, stepZoom, resetZoom]);

  // Intercept trackpad pinch (wheel + ctrlKey/metaKey), Safari gesture*, and mobile 2-finger pinch
  // so ONLY the image zooms — never the outer app!
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        setIsInteracting(true);
        const factor = Math.exp(-e.deltaY * 0.01);
        applyScale(scaleRef.current * factor);
        return;
      }
      if (scaleRef.current > 1) {
        e.preventDefault();
        e.stopPropagation();
        setIsInteracting(true);
        const next = {
          x: offsetRef.current.x - e.deltaX,
          y: offsetRef.current.y - e.deltaY,
        };
        offsetRef.current = next;
        setOffset(next);
      }
    };

    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBaseRef.current = scaleRef.current;
      setIsInteracting(true);
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number };
      if (typeof ge.scale === "number") {
        applyScale(gestureBaseRef.current * ge.scale);
      }
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      setIsInteracting(false);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const [a, b] = [e.touches[0], e.touches[1]];
        pinchRef.current = {
          active: true,
          startDist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1,
          startScale: scaleRef.current,
          startMidX: (a.clientX + b.clientX) / 2,
          startMidY: (a.clientY + b.clientY) / 2,
          baseX: offsetRef.current.x,
          baseY: offsetRef.current.y,
        };
        dragRef.current.active = false;
        setIsInteracting(true);
      } else if (e.touches.length === 1 && scaleRef.current > 1) {
        const t = e.touches[0];
        dragRef.current = {
          active: true,
          startX: t.clientX,
          startY: t.clientY,
          baseX: offsetRef.current.x,
          baseY: offsetRef.current.y,
          moved: false,
        };
        setIsInteracting(true);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current.active) {
        e.preventDefault();
        const [a, b] = [e.touches[0], e.touches[1]];
        const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1;
        const nextScale = clampScale(pinchRef.current.startScale * (dist / pinchRef.current.startDist));
        scaleRef.current = nextScale;
        setScale(nextScale);
        if (nextScale > 1) {
          const midX = (a.clientX + b.clientX) / 2;
          const midY = (a.clientY + b.clientY) / 2;
          const nextOffset = {
            x: pinchRef.current.baseX + (midX - pinchRef.current.startMidX),
            y: pinchRef.current.baseY + (midY - pinchRef.current.startMidY),
          };
          offsetRef.current = nextOffset;
          setOffset(nextOffset);
        } else {
          offsetRef.current = { x: 0, y: 0 };
          setOffset({ x: 0, y: 0 });
        }
      } else if (e.touches.length === 1 && dragRef.current.active && scaleRef.current > 1) {
        e.preventDefault();
        const t = e.touches[0];
        const dx = t.clientX - dragRef.current.startX;
        const dy = t.clientY - dragRef.current.startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragRef.current.moved = true;
        const nextOffset = {
          x: dragRef.current.baseX + dx,
          y: dragRef.current.baseY + dy,
        };
        offsetRef.current = nextOffset;
        setOffset(nextOffset);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinchRef.current.active = false;
      if (e.touches.length === 0) {
        dragRef.current.active = false;
        setIsInteracting(false);
      }
    };

    // Global capture guard while lightbox is open: blocks accidental browser pinch-zoom even over toolbar
    const blockGlobalPinchWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    const blockGlobalGesture = (e: Event) => e.preventDefault();

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    window.addEventListener("wheel", blockGlobalPinchWheel, { passive: false });
    window.addEventListener("gesturestart", blockGlobalGesture, { passive: false });
    window.addEventListener("gesturechange", blockGlobalGesture, { passive: false });

    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("wheel", blockGlobalPinchWheel);
      window.removeEventListener("gesturestart", blockGlobalGesture);
      window.removeEventListener("gesturechange", blockGlobalGesture);
    };
  }, [applyScale]);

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

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || scaleRef.current <= 1) return;
    e.preventDefault();
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      baseX: offsetRef.current.x,
      baseY: offsetRef.current.y,
      moved: false,
    };
    setIsInteracting(true);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragRef.current.moved = true;
    const next = { x: dragRef.current.baseX + dx, y: dragRef.current.baseY + dy };
    offsetRef.current = next;
    setOffset(next);
  };

  const handleMouseUp = () => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      setIsInteracting(false);
    }
  };

  const handleImageClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      lastTapRef.current = 0;
      setIsInteracting(false);
      applyScale(scaleRef.current > 1.05 ? 1 : 2.2);
    } else {
      lastTapRef.current = now;
    }
  };

  const pct = Math.round(scale * 100);

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/94 backdrop-blur-md flex flex-col overflow-hidden overscroll-none select-none"
      role="dialog"
      aria-modal="true"
      aria-label={name}
    >
      {/* Top Toolbar (clears iOS Dynamic Island / status bar via pt-safe) */}
      <div
        className="shrink-0 pt-safe bg-black/80 border-b border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-[52px] px-2.5 sm:px-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-xl px-2.5 sm:px-3 py-2 text-[14px] font-medium bg-white/15 hover:bg-white/25 active:scale-95 text-white transition-all cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
            <span>关闭</span>
          </button>

          <div className="min-w-0 flex-1 text-center px-1">
            <div className="text-[13px] font-mono text-white/85 truncate">{name}</div>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <div className="inline-flex items-center rounded-xl bg-white/12 p-0.5">
              <button
                type="button"
                disabled={scale <= MIN_SCALE + 0.01}
                onClick={() => stepZoom(-1)}
                title="缩小 (-)"
                className="p-1.5 rounded-lg hover:bg-white/15 text-white disabled:opacity-35 cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={resetZoom}
                title="还原 100% (0)"
                className="px-1.5 sm:px-2 text-[11.5px] font-mono text-white/90 hover:text-white cursor-pointer min-w-[44px] text-center"
              >
                {pct}%
              </button>
              <button
                type="button"
                disabled={scale >= MAX_SCALE - 0.01}
                onClick={() => stepZoom(1)}
                title="放大 (+)"
                className="p-1.5 rounded-lg hover:bg-white/15 text-white disabled:opacity-35 cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              {Math.abs(scale - 1) > 0.02 && (
                <button
                  type="button"
                  onClick={resetZoom}
                  title="复位"
                  className="hidden sm:inline-flex p-1.5 rounded-lg hover:bg-white/15 text-white/80 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="inline-flex items-center gap-1 rounded-xl px-2.5 sm:px-3 py-2 text-[13px] font-medium bg-blue-600 hover:bg-blue-500 active:scale-95 text-white transition-all cursor-pointer disabled:opacity-50"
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

      {/* Independent Pinch / Wheel / Drag Stage */}
      <div
        ref={stageRef}
        className={`flex-1 min-h-0 relative flex items-center justify-center p-3 sm:p-6 overflow-hidden ${
          scale > 1 ? (isInteracting ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
        }`}
        style={{ touchAction: "none" }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onClick={() => {
          if (scaleRef.current <= 1.01 && !dragRef.current.moved) onClose();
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
            draggable={false}
            onLoad={() => setLoading(false)}
            onError={() => {
              setLoading(false);
              setFailed(true);
            }}
            onClick={handleImageClick}
            className="max-w-full max-h-full object-contain rounded-lg shadow-2xl will-change-transform"
            style={{
              backgroundColor: "rgba(255,255,255,0.03)",
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
              transformOrigin: "center center",
              transition: isInteracting ? "none" : "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          />
        )}
      </div>

      {/* Subtle Bottom Hint */}
      <div className="shrink-0 pb-safe px-4 py-2 text-center text-[11px] text-white/50 bg-black/75 border-t border-white/10">
        <span className="sm:hidden">双指捏合独立缩放 · 双击放大/还原 · 放大后单指拖动 · 长按存相册</span>
        <span className="hidden sm:inline">触控板双指捏合 / Ctrl+滚轮 独立缩放 · 双击切换放大 · 放大后拖拽或双指平移 · Esc 关闭</span>
      </div>
    </div>
  );
}
