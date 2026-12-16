import "server-only";
import path from "node:path";
import fs from "node:fs";
import { GlobalFonts } from "@napi-rs/canvas";
import type { FontPairId } from "@/lib/types";

/** Font families are registered under private names so system fonts can never shadow them. */
const FILES: { family: string; pkg: string; weights: number[] }[] = [
  { family: "TQ Anton", pkg: "anton", weights: [400] },
  { family: "TQ Archivo Black", pkg: "archivo-black", weights: [400] },
  { family: "TQ Bebas Neue", pkg: "bebas-neue", weights: [400] },
  { family: "TQ DM Serif Display", pkg: "dm-serif-display", weights: [400] },
  { family: "TQ Inter", pkg: "inter", weights: [400, 500, 600, 700, 800] },
  { family: "TQ Montserrat", pkg: "montserrat", weights: [600, 800, 900] },
  { family: "TQ Oswald", pkg: "oswald", weights: [500, 600] },
  { family: "TQ Playfair", pkg: "playfair-display", weights: [700, 800] },
  { family: "TQ Poppins", pkg: "poppins", weights: [500, 700, 800] },
];

let registered = false;

/** Loads the bundled open-licence fonts into the canvas engine once per process. */
export function ensureFonts(): void {
  if (registered) return;
  const root = path.join(process.cwd(), "node_modules", "@fontsource");
  for (const font of FILES) {
    for (const weight of font.weights) {
      const file = path.join(root, font.pkg, "files", `${font.pkg}-latin-${weight}-normal.woff2`);
      if (!fs.existsSync(file)) throw new Error(`Missing font file ${file}. Run "npm install".`);
      GlobalFonts.registerFromPath(file, font.family);
    }
  }
  registered = true;
}

export interface FontStyle {
  family: string;
  weight: number;
  /** Render in capitals. */
  upper: boolean;
  /** Letter spacing as a fraction of the font size. */
  tracking: number;
  /** Line height as a multiple of the font size. */
  leading: number;
  /** Relative size correction so different display faces look equally large. */
  scale: number;
}

export interface FontPair {
  id: FontPairId;
  label: string;
  /** Headlines. */
  display: FontStyle;
  /** Small caps style labels: badges, chips, eyebrow text. */
  label2: FontStyle;
  /** Sub-heads, buttons and body copy. */
  body: FontStyle;
  bodyBold: FontStyle;
}

const inter = (weight: number): FontStyle => ({ family: "TQ Inter", weight, upper: false, tracking: -0.01, leading: 1.28, scale: 1 });
const oswaldLabel: FontStyle = { family: "TQ Oswald", weight: 600, upper: true, tracking: 0.08, leading: 1.1, scale: 1 };
const interLabel: FontStyle = { family: "TQ Inter", weight: 800, upper: true, tracking: 0.09, leading: 1.1, scale: 0.86 };

export const FONT_PAIRS: Record<FontPairId, FontPair> = {
  bold: {
    id: "bold",
    label: "Bold condensed",
    display: { family: "TQ Anton", weight: 400, upper: true, tracking: 0.014, leading: 1.06, scale: 1.08 },
    label2: oswaldLabel,
    body: inter(500),
    bodyBold: inter(700),
  },
  impact: {
    id: "impact",
    label: "Tall poster",
    display: { family: "TQ Bebas Neue", weight: 400, upper: true, tracking: 0.01, leading: 0.98, scale: 1.22 },
    label2: oswaldLabel,
    body: inter(500),
    bodyBold: inter(700),
  },
  strong: {
    id: "strong",
    label: "Heavy grotesque",
    display: { family: "TQ Archivo Black", weight: 400, upper: false, tracking: -0.02, leading: 1.06, scale: 0.86 },
    label2: interLabel,
    body: inter(500),
    bodyBold: inter(700),
  },
  modern: {
    id: "modern",
    label: "Modern geometric",
    display: { family: "TQ Montserrat", weight: 800, upper: false, tracking: -0.025, leading: 1.08, scale: 0.86 },
    label2: { family: "TQ Montserrat", weight: 800, upper: true, tracking: 0.1, leading: 1.1, scale: 0.84 },
    body: inter(500),
    bodyBold: inter(700),
  },
  friendly: {
    id: "friendly",
    label: "Friendly rounded",
    display: { family: "TQ Poppins", weight: 800, upper: false, tracking: -0.02, leading: 1.1, scale: 0.86 },
    label2: { family: "TQ Poppins", weight: 700, upper: true, tracking: 0.08, leading: 1.1, scale: 0.84 },
    body: { family: "TQ Poppins", weight: 500, upper: false, tracking: 0, leading: 1.32, scale: 0.97 },
    bodyBold: { family: "TQ Poppins", weight: 700, upper: false, tracking: 0, leading: 1.32, scale: 0.97 },
  },
  classic: {
    id: "classic",
    label: "Classic serif",
    display: { family: "TQ Playfair", weight: 800, upper: false, tracking: -0.01, leading: 1.1, scale: 0.9 },
    label2: interLabel,
    body: inter(500),
    bodyBold: inter(700),
  },
  editorial: {
    id: "editorial",
    label: "Elegant serif",
    display: { family: "TQ DM Serif Display", weight: 400, upper: false, tracking: -0.005, leading: 1.08, scale: 0.98 },
    label2: interLabel,
    body: inter(500),
    bodyBold: inter(700),
  },
};

export function fontPair(id: FontPairId | undefined): FontPair {
  return FONT_PAIRS[id ?? "bold"] ?? FONT_PAIRS.bold;
}
