import { SAGE_PALETTE } from "@/styles/sage-tokens";

/**
 * Light sage-to-white palette for the Star Atlas floating-cube graph view.
 * Matches the Dashboard theme (Manrope, #D4F57A lime, #141812 ink, corner-bracket buttons).
 */
export const ATLAS_PALETTE = {
  // Bright sage-to-white backdrop (CSS layer shows through transparent WebGL canvas)
  backdropGradient: SAGE_PALETTE.backdropGradient,
  background: "#EBF0E6",

  // Frosted light surfaces (TopBar, ReadingPanel, Label pills)
  panelBg: "rgba(247, 250, 245, 0.90)",
  panelBgSolid: "#F7FAF5",
  panelSurface: "rgba(235, 241, 231, 0.78)",
  panelSurfaceSolid: "#EDF2E9",
  panelBorder: "rgba(20, 24, 18, 0.13)",
  topBarBg: "rgba(244, 248, 241, 0.84)",
  topBarBorder: "rgba(20, 24, 18, 0.12)",

  // Ink typography
  text: SAGE_PALETTE.ink,
  textSoft: SAGE_PALETTE.inkSoft,
  textMuted: SAGE_PALETTE.inkMuted,

  // 3D base sheet (frosted white tiles)
  sheetTile: "#F6F8F4",
  sheetTileTop: "#FFFFFF",
  sheetTileEdge: "#CFD8C7",
  sheetRippleGlow: "#D4F57A",
  sheetRippleWhite: "#FCFEF6",

  // 3D concept cubes
  lime: SAGE_PALETTE.lime,
  limeRich: "#BFE856",
  limeGlow: "#DFF998",
  limeEdge: "#4A611B",
  limeBg: "rgba(212, 245, 122, 0.34)",
  limeBorder: "rgba(86, 114, 30, 0.45)",
  limeText: "#2F420F",

  whiteGlass: "#FFFFFF",
  whiteGlassShade: "#DCE4D6",
  darkEdge: "#1D2419",
  selectedOutline: "#141812",

  externalInner: "#2E3829",
  externalInnerLime: "#4F6B1A",
  externalInnerCoral: "#9E3426",

  // Missing prerequisite path (coral)
  coral: "#E46350",
  coralDark: "#A93B2C",
  coralBg: "rgba(228, 99, 80, 0.11)",
  coralBorder: "rgba(181, 69, 52, 0.38)",

  // Edges
  edgeFaint: "#1E261A",
  edgeKnown: "#709822",
  edgeKnownGlow: "#D4F57A",
  edgeMissing: "#D94F3C",

  // Compatibility aliases kept to avoid breaking any legacy helper
  innerCore: "#FFFFFF",
  grid: "rgba(20, 24, 18, 0.12)",
  gold: SAGE_PALETTE.lime,
  goldDim: "#709822",
  goldBg: "rgba(212, 245, 122, 0.32)",
  goldBorder: "rgba(86, 114, 30, 0.42)",
} as const;

export const ATLAS_FONTS = {
  serif: "var(--font-stix), Georgia, serif",
  sans: "var(--font-manrope), system-ui, sans-serif",
  ui: "var(--font-manrope), system-ui, sans-serif",
} as const;

export const CUBE_GEOMETRY = {
  sheetPitch: 1.0,
  sheetTileSize: 0.9,
  sheetTileHeight: 0.13,
  sheetTileBevel: 0.03,
  curveSegments: 14,
  curveBowFactor: 0.12,
  /** Default near-isometric viewing direction (normalized inside layout/camera). */
  defaultViewDir: [1.0, 0.72, 1.0] as const,
} as const;

/** Kept for legacy tower-layout.ts compatibility only. */
export const TOWER_GEOMETRY = {
  innerRadius: 3.2,
  radiusStep: 1.55,
  yStep: 2.15,
  gemRadius: 0.44,
  coreScale: 0.92,
  haloScale: 1.38,
  curveBowFactor: 0.14,
  curveSegments: 14,
} as const;
