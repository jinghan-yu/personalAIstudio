import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  RotateCcw,
  Share,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { isIOSDevice, safeDownloadFile } from "../lib/download";

interface PdfLightboxProps {
  url: string;
  downloadUrl: string;
  name: string;
  onClose: () => void;
  onNeedTapShare?: (file: File) => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const MAX_CANVAS_AREA_DESKTOP = 12_000_000;
const MAX_CANVAS_AREA_IOS = 6_000_000; // Keep total multi-page GPU VRAM safe on iOS WebKit

function clampZoom(v: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(v * 100) / 100));
}

interface PdfPageProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  baseWidth: number;
  zoom: number;
  defaultRatio: number;
  scrollRoot: HTMLDivElement | null;
  onVisible: (pageNumber: number, ratio: number) => void;
  registerNode: (pageNumber: number, node: HTMLDivElement | null) => void;
}

const PdfPageView = React.memo(function PdfPageView({
  doc,
  pageNumber,
  baseWidth,
  zoom,
  defaultRatio,
  scrollRoot,
  onVisible,
  registerNode,
}: PdfPageProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [inRange, setInRange] = useState(pageNumber <= 2);
  const [pageRatio, setPageRatio] = useState<number>(defaultRatio);
  const [rendered, setRendered] = useState(false);

  const cssWidth = Math.max(160, Math.round(baseWidth * zoom));
  const cssHeight = Math.round(cssWidth * pageRatio);

  useEffect(() => {
    registerNode(pageNumber, wrapRef.current);
    return () => registerNode(pageNumber, null);
  }, [pageNumber, registerNode]);

  // Virtualize PDF pages: render near the viewport and recycle off-screen canvas VRAM on leave
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setInRange(entry.isIntersecting);
      },
      { root: scrollRoot, rootMargin: "900px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRoot]);

  // Explicitly release canvas GPU backing store on unmount (iOS WebKit caches detached canvases)
  useEffect(() => {
    return () => {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  // Track which page is currently centered in the viewport
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        onVisible(pageNumber, entry.isIntersecting ? entry.intersectionRatio : 0);
      },
      { root: scrollRoot, threshold: [0, 0.25, 0.5, 0.75, 1] }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [pageNumber, scrollRoot, onVisible]);

  // Render vector PDF page to Retina canvas (and release bitmap memory when scrolled far away)
  useEffect(() => {
    if (!inRange) {
      setRendered(false);
      const canvas = canvasRef.current;
      if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const unscaled = page.getViewport({ scale: 1 });
        const ratio = unscaled.height / unscaled.width;
        setPageRatio(ratio);

        const cssScale = cssWidth / unscaled.width;
        const viewport = page.getViewport({ scale: cssScale });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const ios = isIOSDevice();
        const maxCanvasArea = ios ? MAX_CANVAS_AREA_IOS : MAX_CANVAS_AREA_DESKTOP;
        const rawDpr = Math.min(window.devicePixelRatio || 1, ios ? 2 : 2.5);
        const areaAt1x = Math.max(1, viewport.width * viewport.height);
        const safeDpr = Math.min(rawDpr, Math.sqrt(maxCanvasArea / areaAt1x));
        const dpr = Math.max(1, safeDpr);

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        renderTask = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (!cancelled) setRendered(true);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.name : "";
        if (msg !== "RenderingCancelledException") {
          console.error(`PDF page ${pageNumber} render error:`, err);
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [doc, pageNumber, inRange, cssWidth]);

  return (
    <div
      ref={wrapRef}
      className="relative mx-auto rounded-lg overflow-hidden shadow-2xl bg-white shrink-0"
      style={{ width: cssWidth, minHeight: cssHeight }}
    >
      <canvas ref={canvasRef} className="block bg-white" />
      {!rendered && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/95 text-slate-400 text-[12px] gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
          <span>第 {pageNumber} 页</span>
        </div>
      )}
    </div>
  );
});

export function PdfLightbox({
  url,
  downloadUrl,
  name,
  onClose,
  onNeedTapShare,
}: PdfLightboxProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [defaultRatio, setDefaultRatio] = useState(1.414);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [previewRatio, setPreviewRatio] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [containerWidth, setContainerWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 800
  );
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  const zoomRef = useRef(1);
  const previewRatioRef = useRef(1);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const cachedFileRef = useRef<File | null>(null);
  const pageNodesRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const visibleRatiosRef = useRef<Map<number, number>>(new Map());
  const ios = isIOSDevice();

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const commitZoom = useCallback((nextRaw: number) => {
    const next = clampZoom(nextRaw);
    zoomRef.current = next;
    previewRatioRef.current = 1;
    setPreviewRatio(1);
    setZoom(next);
  }, []);

  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      const cur = zoomRef.current * previewRatioRef.current;
      if (dir > 0) {
        const next = ZOOM_STEPS.find((s) => s > cur + 0.04) ?? MAX_ZOOM;
        commitZoom(next);
      } else {
        const prev = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.04) ?? MIN_ZOOM;
        commitZoom(prev);
      }
    },
    [commitZoom]
  );

  // Keyboard shortcuts (intercept Cmd/Ctrl + +/-/0 so browser never zooms the outer app)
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
        commitZoom(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, stepZoom, commitZoom]);

  // Intercept trackpad pinch (wheel + ctrlKey/metaKey), Safari gesture*, and iOS 2-finger pinch
  // so ONLY the PDF zooms (smooth GPU preview -> sharp Retina canvas commit on settle)
  useEffect(() => {
    const el = scrollRoot;
    if (!el) return;

    const scheduleWheelCommit = () => {
      if (wheelCommitTimerRef.current) window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = window.setTimeout(() => {
        wheelCommitTimerRef.current = null;
        if (Math.abs(previewRatioRef.current - 1) > 0.005) {
          commitZoom(zoomRef.current * previewRatioRef.current);
        }
      }, 150);
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const factor = Math.exp(-e.deltaY * 0.01);
        const targetZoom = clampZoom(zoomRef.current * previewRatioRef.current * factor);
        const ratio = targetZoom / zoomRef.current;
        previewRatioRef.current = ratio;
        setPreviewRatio(ratio);
        scheduleWheelCommit();
      }
    };

    const onGestureStart = (e: Event) => {
      e.preventDefault();
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number };
      if (typeof ge.scale === "number") {
        const targetZoom = clampZoom(zoomRef.current * ge.scale);
        const ratio = targetZoom / zoomRef.current;
        previewRatioRef.current = ratio;
        setPreviewRatio(ratio);
      }
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      if (Math.abs(previewRatioRef.current - 1) > 0.005) {
        commitZoom(zoomRef.current * previewRatioRef.current);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const [a, b] = [e.touches[0], e.touches[1]];
        pinchStartDistRef.current = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDistRef.current) {
        e.preventDefault();
        const [a, b] = [e.touches[0], e.touches[1]];
        const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1;
        const targetZoom = clampZoom(zoomRef.current * (dist / pinchStartDistRef.current));
        const ratio = targetZoom / zoomRef.current;
        previewRatioRef.current = ratio;
        setPreviewRatio(ratio);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2 && pinchStartDistRef.current !== null) {
        pinchStartDistRef.current = null;
        if (Math.abs(previewRatioRef.current - 1) > 0.005) {
          commitZoom(zoomRef.current * previewRatioRef.current);
        }
      }
    };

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
      if (wheelCommitTimerRef.current) window.clearTimeout(wheelCommitTimerRef.current);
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
  }, [scrollRoot, commitZoom]);

  // Observe container width for responsive fit-to-width rendering
  useEffect(() => {
    if (!scrollRoot) return;
    const update = () => setContainerWidth(scrollRoot.clientWidth || window.innerWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(scrollRoot);
    return () => ro.disconnect();
  }, [scrollRoot]);

  // Load PDF bytes once (clone into cachedFileRef before PDF.js transfers buffer to worker)
  useEffect(() => {
    let alive = true;
    let activeTask: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setError(null);
    setDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    cachedFileRef.current = null;
    visibleRatiosRef.current.clear();

    (async () => {
      try {
        const [pdfjs, res] = await Promise.all([
          import("pdfjs-dist"),
          fetch(url, { credentials: "include" }),
        ]);
        if (!res.ok) {
          throw new Error(`无法加载 PDF (${res.status})`);
        }
        const buf = await res.arrayBuffer();
        if (!alive) return;

        // Clone BEFORE passing to pdfjs worker (which detaches the underlying ArrayBuffer)
        cachedFileRef.current = new File([buf.slice(0)], name, {
          type: "application/pdf",
        });

        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        const loadingTask = pdfjs.getDocument({
          data: new Uint8Array(buf),
        });
        activeTask = loadingTask;
        const pdf = await loadingTask.promise;
        if (!alive) {
          await loadingTask.destroy().catch(() => {});
          return;
        }

        try {
          const firstPage = await pdf.getPage(1);
          const vp = firstPage.getViewport({ scale: 1 });
          if (alive && vp.width > 0) setDefaultRatio(vp.height / vp.width);
        } catch {
          // keep default A4 ratio
        }

        if (alive) {
          setDoc(pdf);
          setNumPages(pdf.numPages);
          setLoading(false);
        }
      } catch (err) {
        if (!alive) return;
        setError(err instanceof Error ? err.message : "PDF 加载失败");
        setLoading(false);
      }
    })();

    return () => {
      alive = false;
      if (activeTask) {
        void activeTask.destroy().catch(() => {});
      }
    };
  }, [url, name]);

  const registerNode = useCallback((pageNumber: number, node: HTMLDivElement | null) => {
    if (node) pageNodesRef.current.set(pageNumber, node);
    else pageNodesRef.current.delete(pageNumber);
  }, []);

  const handlePageVisible = useCallback((pageNumber: number, ratio: number) => {
    if (ratio > 0) visibleRatiosRef.current.set(pageNumber, ratio);
    else visibleRatiosRef.current.delete(pageNumber);

    let bestPage = 1;
    let bestRatio = -1;
    for (const [p, r] of visibleRatiosRef.current.entries()) {
      if (r > bestRatio || (r === bestRatio && p < bestPage)) {
        bestRatio = r;
        bestPage = p;
      }
    }
    if (bestRatio > 0) setCurrentPage(bestPage);
  }, []);

  const jumpToPage = useCallback(
    (target: number) => {
      const clamped = Math.max(1, Math.min(numPages, target));
      const el = pageNodesRef.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        setCurrentPage(clamped);
      }
    },
    [numPages]
  );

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

  const horizontalPad = containerWidth < 640 ? 16 : 48;
  const baseWidth = Math.min(Math.max(240, containerWidth - horizontalPad), 900);
  const displayPct = Math.round(zoom * previewRatio * 100);

  return (
    <div
      className="fixed inset-0 z-[60] bg-[#14171f] flex flex-col overflow-hidden overscroll-none"
      role="dialog"
      aria-modal="true"
      aria-label={name}
    >
      {/* Top Toolbar (clears iOS Dynamic Island / status bar via pt-safe) */}
      <div className="shrink-0 pt-safe bg-[#0f1218]/95 border-b border-white/10">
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
            <div className="text-[13px] font-mono text-white/90 truncate">{name}</div>
            {numPages > 0 && (
              <div className="text-[11px] text-white/55 leading-tight">
                第 {currentPage} / {numPages} 页
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <div className="inline-flex items-center rounded-xl bg-white/12 p-0.5">
              <button
                type="button"
                disabled={zoom * previewRatio <= MIN_ZOOM + 0.01}
                onClick={() => stepZoom(-1)}
                title="缩小 (-)"
                className="p-1.5 rounded-lg hover:bg-white/15 text-white disabled:opacity-35 cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => commitZoom(1)}
                title="重置 100% (0)"
                className="px-1.5 sm:px-2 text-[11.5px] font-mono text-white/90 hover:text-white cursor-pointer min-w-[44px] text-center"
              >
                {displayPct}%
              </button>
              <button
                type="button"
                disabled={zoom * previewRatio >= MAX_ZOOM - 0.01}
                onClick={() => stepZoom(1)}
                title="放大 (+)"
                className="p-1.5 rounded-lg hover:bg-white/15 text-white disabled:opacity-35 cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              {Math.abs(zoom * previewRatio - 1) > 0.02 && (
                <button
                  type="button"
                  onClick={() => commitZoom(1)}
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

      {/* Multi-page Scrollable Canvas Area */}
      <div
        ref={setScrollRoot}
        className={`flex-1 min-h-0 overscroll-contain px-2 sm:px-6 py-4 ${
          zoom * previewRatio > 1.01
            ? "overflow-auto touch-pan-x touch-pan-y"
            : "overflow-y-auto overflow-x-hidden overscroll-x-none touch-pan-y"
        }`}
      >
        {loading ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-white/75 text-[13.5px]">
            <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
            <span>正在渲染 PDF...</span>
          </div>
        ) : error ? (
          <div className="h-full flex items-center justify-center">
            <div className="rounded-2xl px-6 py-5 bg-white/10 text-center space-y-3 max-w-[340px]">
              <div className="text-[14px] text-white/90">{error}</div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleSave}
                  className="rounded-xl px-4 py-2 text-[13px] font-medium bg-blue-600 text-white cursor-pointer"
                >
                  {ios ? "分享 / 外部打开" : "直接下载"}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl px-4 py-2 text-[13px] font-medium bg-white/15 text-white cursor-pointer"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        ) : doc ? (
          <div
            className="flex flex-col items-center gap-3 sm:gap-4 pb-16 origin-top"
            style={{
              ...(zoom > 1 ? { minWidth: Math.round(baseWidth * zoom) + horizontalPad } : {}),
              ...(Math.abs(previewRatio - 1) > 0.005
                ? { transform: `scale(${previewRatio})`, transformOrigin: "top center" }
                : {}),
            }}
          >
            {Array.from({ length: numPages }, (_, idx) => (
              <PdfPageView
                key={idx + 1}
                doc={doc}
                pageNumber={idx + 1}
                baseWidth={baseWidth}
                zoom={zoom}
                defaultRatio={defaultRatio}
                scrollRoot={scrollRoot}
                onVisible={handlePageVisible}
                registerNode={registerNode}
              />
            ))}
          </div>
        ) : null}
      </div>

      {/* Bottom Floating Page Navigation Pill (when multi-page) */}
      {numPages > 1 && !loading && !error && (
        <div className="shrink-0 pb-safe bg-[#0f1218]/92 border-t border-white/10 px-4 py-2 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => jumpToPage(currentPage - 1)}
            className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-[12.5px] bg-white/10 hover:bg-white/20 text-white disabled:opacity-35 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>上一页</span>
          </button>

          <select
            value={currentPage}
            onChange={(e) => jumpToPage(Number(e.target.value))}
            aria-label="跳转到指定页"
            className="rounded-xl px-3 py-1.5 text-[12.5px] font-mono bg-white/12 text-white border border-white/15 outline-none cursor-pointer"
          >
            {Array.from({ length: numPages }, (_, idx) => (
              <option key={idx + 1} value={idx + 1} className="bg-slate-900 text-white">
                第 {idx + 1} / {numPages} 页
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={currentPage >= numPages}
            onClick={() => jumpToPage(currentPage + 1)}
            className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-[12.5px] bg-white/10 hover:bg-white/20 text-white disabled:opacity-35 cursor-pointer"
          >
            <span>下一页</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
