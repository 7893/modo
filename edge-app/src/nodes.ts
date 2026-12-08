export type RegionGroup = "CN" | "SG" | "JP" | "US" | "OTHER";

export interface RegionInfo {
  group: RegionGroup;
  city: string;
  lon: number;
  lat: number;
}

/**
 * Generic public cloud region coordinates (no private inventory or IPs).
 * Nodes discovered from MySQL telemetry map onto this catalog via their region tag.
 */
export const REGION_CATALOG: Record<string, RegionInfo> = {
  "cn-beijing": { group: "CN", city: "Beijing", lon: 116.41, lat: 39.9 },
  "cn-shanghai": { group: "CN", city: "Shanghai", lon: 121.47, lat: 31.23 },
  "cn-shenzhen": { group: "CN", city: "Shenzhen", lon: 114.06, lat: 22.54 },
  "ap-hongkong": { group: "CN", city: "Hong Kong", lon: 114.17, lat: 22.32 },
  "ap-singapore": { group: "SG", city: "Singapore", lon: 103.82, lat: 1.35 },
  "ap-osaka": { group: "JP", city: "Osaka", lon: 135.5, lat: 34.69 },
  "ap-tokyo": { group: "JP", city: "Tokyo", lon: 139.65, lat: 35.68 },
  "ap-seoul": { group: "JP", city: "Seoul", lon: 126.98, lat: 37.57 },
  "us-ashburn": { group: "US", city: "Ashburn", lon: -77.49, lat: 39.04 },
  "us-east": { group: "US", city: "Ashburn", lon: -77.49, lat: 39.04 },
  "us-east1": { group: "US", city: "US-East", lon: -80.0, lat: 33.2 },
  "us-central1": { group: "US", city: "Iowa", lon: -95.86, lat: 41.26 },
  "us-west": { group: "US", city: "San Jose", lon: -121.89, lat: 37.34 },
  "us-west1": { group: "US", city: "Oregon", lon: -121.18, lat: 45.59 },
  "us-west2": { group: "US", city: "Los Angeles", lon: -118.24, lat: 34.05 },
  "us-sanjose": { group: "US", city: "San Jose", lon: -121.89, lat: 37.34 },
};

const GROUP_PALETTES: Record<RegionGroup, readonly string[]> = {
  CN: ["#f07167", "#f4a261", "#e05780", "#e9c46a"],
  SG: ["#2ec4b6", "#52b788"],
  JP: ["#4cc9f0", "#72efdd", "#4895ef", "#90be6d", "#a8dadc", "#64dfdf"],
  US: ["#ffd166", "#f77f00", "#c7f9cc", "#b5e48c", "#ff9f1c", "#e9c46a"],
  OTHER: ["#94a3b8", "#cbd5e1"],
};

export function inferRegionFromName(name: string): string {
  const upper = name.toUpperCase();
  if (upper.startsWith("CN")) return "cn-beijing";
  if (upper.startsWith("SG")) return "ap-singapore";
  if (upper.startsWith("JP")) return "ap-tokyo";
  if (upper.startsWith("US")) return "us-ashburn";
  return "";
}

export function resolveRegion(name: string, rawRegion: string | null | undefined): RegionInfo {
  const key = (rawRegion || "").trim().toLowerCase() || inferRegionFromName(name);
  if (REGION_CATALOG[key]) return REGION_CATALOG[key];
  const fallback = inferRegionFromName(name);
  if (fallback && REGION_CATALOG[fallback]) return REGION_CATALOG[fallback];
  return { group: "OTHER", city: key || "Global", lon: 180, lat: 20 };
}

export function assignNodeColors(
  nodes: readonly { name: string; group: RegionGroup; hub: boolean }[],
): Record<string, string> {
  const buckets: Record<string, number> = {};
  const colors: Record<string, string> = {};
  for (const n of nodes) {
    if (n.hub) {
      colors[n.name] = "#eebf70";
      continue;
    }
    const palette = GROUP_PALETTES[n.group] || GROUP_PALETTES.OTHER;
    const idx = buckets[n.group] ?? 0;
    buckets[n.group] = idx + 1;
    colors[n.name] = palette[idx % palette.length];
  }
  return colors;
}
