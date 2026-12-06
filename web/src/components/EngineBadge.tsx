import React from "react";
import type { EngineId } from "../types";

export const ENGINE_META: Record<
  EngineId,
  {
    id: EngineId;
    label: string;
    shortLabel: string;
    subtitle: string;
    accent: string;
    bgSoft: string;
    borderSoft: string;
  }
> = {
  agy: {
    id: "agy",
    label: "Antigravity",
    shortLabel: "AGY",
    subtitle: "Google Gemini Agent",
    accent: "#4f8bff",
    bgSoft: "rgba(79, 139, 255, 0.13)",
    borderSoft: "rgba(79, 139, 255, 0.32)",
  },
  codex: {
    id: "codex",
    label: "Codex",
    shortLabel: "Codex",
    subtitle: "OpenAI Coding Agent",
    accent: "#10a37f",
    bgSoft: "rgba(16, 163, 127, 0.13)",
    borderSoft: "rgba(16, 163, 127, 0.32)",
  },
  claude: {
    id: "claude",
    label: "Claude Code",
    shortLabel: "Claude",
    subtitle: "Anthropic Agent (Queued)",
    accent: "#d97757",
    bgSoft: "rgba(217, 119, 87, 0.14)",
    borderSoft: "rgba(217, 119, 87, 0.34)",
  },
};

export function EngineIcon({ engine, className = "w-4 h-4" }: { engine: EngineId; className?: string }) {
  if (engine === "claude") {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none">
        <path
          d="M12 2.5L14.3 9.2L21 11.5L14.3 13.8L12 20.5L9.7 13.8L3 11.5L9.7 9.2L12 2.5Z"
          fill="#d97757"
        />
      </svg>
    );
  }
  if (engine === "codex") {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none">
        <rect x="3" y="4" width="18" height="16" rx="4" stroke="#10a37f" strokeWidth="2" />
        <path d="M8 9.5L11 12L8 14.5M13 14.5H16.5" stroke="#10a37f" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none">
      <circle cx="12" cy="12" r="9" stroke="#4f8bff" strokeWidth="1.9" />
      <path d="M12 6.5L16.5 16L12 13.7L7.5 16L12 6.5Z" fill="#4f8bff" />
    </svg>
  );
}

export function EnginePill({ engine, compact = false }: { engine: EngineId; compact?: boolean }) {
  const meta = ENGINE_META[engine];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium select-none"
      style={{
        backgroundColor: meta.bgSoft,
        border: `1px solid ${meta.borderSoft}`,
        color: meta.accent,
      }}
    >
      <EngineIcon engine={engine} className="w-3 h-3 shrink-0" />
      <span>{compact ? meta.shortLabel : meta.label}</span>
    </span>
  );
}
