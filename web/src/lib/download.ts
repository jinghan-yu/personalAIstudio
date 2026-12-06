export function isIOSDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports MacIntel with touch points
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

export function triggerDesktopDownload(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

const MAX_IOS_SHARE_BYTES = 80 * 1024 * 1024;

export interface SafeDownloadOptions {
  cachedFile?: File | null;
  onBusyChange?: (busyName: string | null) => void;
  onNeedTapShare?: (file: File) => void;
}

/**
 * Download a workspace file safely across Desktop browsers, macOS Safari/Chrome PWAs,
 * and iOS Standalone PWAs without ever trapping the user on an uncloseable QuickLook page
 * or spawning duplicate desktop PWA windows.
 */
export async function safeDownloadFile(
  url: string,
  filename: string,
  opts: SafeDownloadOptions = {}
): Promise<void> {
  if (!isIOSDevice()) {
    triggerDesktopDownload(url, filename);
    return;
  }

  // Fast path on iOS: if file is already pre-fetched in memory, invoke native Share Sheet synchronously (0ms)
  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };
  if (opts.cachedFile && nav.share && nav.canShare?.({ files: [opts.cachedFile] })) {
    try {
      await nav.share({ files: [opts.cachedFile], title: filename });
      return;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
    }
  }

  opts.onBusyChange?.(filename);
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) {
      throw new Error(`下载失败 (${res.status})`);
    }
    const lenHeader = Number(res.headers.get("content-length") || "0");
    if (lenHeader > MAX_IOS_SHARE_BYTES) {
      // Very large files (>80 MB): open in dismissible Safari sheet instead of buffering in RAM
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }

    const blob = await res.blob();
    const file = new File([blob], filename, {
      type: blob.type || "application/octet-stream",
    });

    if (nav.share && nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: filename });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        // Gesture may have expired while fetching over network; offer a 0ms one-tap share pill
        if (opts.onNeedTapShare) {
          opts.onNeedTapShare(file);
          return;
        }
      }
    }

    // Fallback on iOS: open in _blank so iOS presents a dismissible sheet with a "Done" button
    // instead of replacing the standalone PWA root page.
    window.open(url, "_blank", "noopener,noreferrer");
  } catch (err) {
    console.error("safeDownloadFile failed:", err);
    window.open(url, "_blank", "noopener,noreferrer");
  } finally {
    opts.onBusyChange?.(null);
  }
}
