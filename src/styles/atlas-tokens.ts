export const ATLAS_PALETTE = {
  background: "#070B16",
  innerCore: "#0B1224",
  panelBg: "#0F1626",
  panelSurface: "#151F35",
  panelBorder: "#24324E",
  topBarBg: "#0F1626",
  topBarBorder: "#24324E",
  text: "#E8ECF5",
  textMuted: "#93A3BF",
  grid: "#2B3C5E",
  gold: "#FFC857",
  goldDim: "#A67C23",
  coral: "#FF7A66",
  coralBg: "#2B181A",
  coralBorder: "#7A332D",
  goldBg: "#262012",
  goldBorder: "#7A6024",
} as const;

export const ATLAS_FONTS = {
  serif: "var(--font-stix), Georgia, serif",
  sans: "var(--font-alegreya), system-ui, sans-serif",
} as const;

export const TOWER_GEOMETRY = {
  innerRadius: 3.2,
  radiusStep: 1.55,
  yStep: 2.35,
  gemRadius: 0.44,
  coreScale: 0.92,
  haloScale: 1.38,
  curveBowFactor: 0.16,
  curveSegments: 16,
} as const;
