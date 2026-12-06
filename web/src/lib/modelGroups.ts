import type { EngineModelOption } from "../types";

export interface AgyTierOption {
  level: string;
  label: string;
  modelId: string;
}

export interface AgyModelGroup {
  baseId: string;
  baseLabel: string;
  tiers: AgyTierOption[];
  standaloneModelId?: string;
}

const TIER_ORDER: Record<string, number> = {
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
};

const TIER_LABELS: Record<string, string> = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
};

const ID_TIER_RE = /^(.+)-(minimal|low|medium|high|xhigh)$/i;
const LABEL_TIER_RE = /^(.+?)\s*\((Minimal|Low|Medium|High|XHigh)\)$/i;

export function groupAgyModels(models: EngineModelOption[]): AgyModelGroup[] {
  const groups: AgyModelGroup[] = [];
  const byBase = new Map<string, AgyModelGroup>();

  for (const m of models) {
    const idMatch = m.id.match(ID_TIER_RE);
    const labelMatch = m.label.match(LABEL_TIER_RE);
    if (idMatch) {
      const baseId = idMatch[1];
      const level = idMatch[2].toLowerCase();
      const baseLabel = labelMatch ? labelMatch[1].trim() : m.label;
      let grp = byBase.get(baseId);
      if (!grp) {
        grp = { baseId, baseLabel, tiers: [] };
        byBase.set(baseId, grp);
        groups.push(grp);
      }
      if (!grp.tiers.some((t) => t.level === level)) {
        grp.tiers.push({
          level,
          label: TIER_LABELS[level] || level,
          modelId: m.id,
        });
      }
    } else {
      groups.push({
        baseId: m.id,
        baseLabel: m.label,
        tiers: [],
        standaloneModelId: m.id,
      });
    }
  }

  for (const g of groups) {
    if (g.tiers.length > 0) {
      g.tiers.sort((a, b) => (TIER_ORDER[a.level] ?? 99) - (TIER_ORDER[b.level] ?? 99));
    }
  }

  return groups;
}

export function resolveAgySelection(
  groups: AgyModelGroup[],
  selectedModelId: string
): { group: AgyModelGroup | undefined; tier: AgyTierOption | undefined } {
  for (const g of groups) {
    if (g.standaloneModelId === selectedModelId) {
      return { group: g, tier: undefined };
    }
    const foundTier = g.tiers.find((t) => t.modelId === selectedModelId);
    if (foundTier) {
      return { group: g, tier: foundTier };
    }
  }
  const first = groups[0];
  if (!first) return { group: undefined, tier: undefined };
  const preferredTier =
    first.tiers.find((t) => t.level === "high") ||
    first.tiers[first.tiers.length - 1];
  return { group: first, tier: preferredTier };
}

export function pickAgyModelId(
  groups: AgyModelGroup[],
  baseId: string,
  preferredLevel?: string
): string {
  const grp = groups.find((g) => g.baseId === baseId) || groups[0];
  if (!grp) return "";
  if (grp.standaloneModelId) return grp.standaloneModelId;
  if (preferredLevel) {
    const exact = grp.tiers.find((t) => t.level === preferredLevel);
    if (exact) return exact.modelId;
  }
  const high = grp.tiers.find((t) => t.level === "high");
  return high?.modelId || grp.tiers[grp.tiers.length - 1]?.modelId || "";
}
