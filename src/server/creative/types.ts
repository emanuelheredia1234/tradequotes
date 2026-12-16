import type { Image } from "@napi-rs/canvas";
import type { BrandKit, CreativeFormat, CreativeSpec } from "@/lib/types";
import type { FontPair } from "./fonts";
import type { Ctx, Rect } from "./draw";

/** Everything about the business that ads may show. */
export interface RenderBrand {
  name: string;
  phone: string | null;
  /** Short display address of the quote page, e.g. "tradequotes.app/q/summit". */
  displayUrl: string;
  /** Full URL encoded in QR codes. */
  quoteUrl: string;
  city: string | null;
  colors: BrandKit["colors"];
  fontPair: BrandKit["fontPair"];
  tagline: string;
  /** Short trust claims the contractor confirmed, e.g. "Licensed & Insured". */
  badges: string[];
  rating: { value: number; count: number } | null;
  /** Licence text that must appear in advertising where the law requires it, e.g. "Lic. #1045678". */
  licenseLine: string | null;
  logo: Buffer | null;
}

export interface RenderPhotoInput {
  id: string;
  data: Buffer;
  focus?: { x: number; y: number };
}

export interface RenderInput {
  spec: CreativeSpec;
  brand: RenderBrand;
  photos: RenderPhotoInput[];
}

export interface LoadedPhoto {
  id: string;
  image: Image;
  /** Blurred copy for backdrops, loaded on demand by templates that ask for it. */
  blurred: Image | null;
  focus: { x: number; y: number };
}

/** Resolved colours every template draws with, already checked for contrast. */
export interface Palette {
  primary: string;
  accent: string;
  ink: string;
  paper: string;
  /** Text colour on a primary-coloured surface. */
  onPrimary: string;
  onAccent: string;
  /** Accent adjusted to stay readable on dark photo scrims. */
  accentOnDark: string;
  /** Accent adjusted to stay readable on the paper colour. */
  accentOnPaper: string;
  /** Primary adjusted to stay readable on the paper colour. */
  primaryOnPaper: string;
}

/** What a template receives to draw one frame. */
export interface Scene {
  ctx: Ctx;
  W: number;
  H: number;
  format: CreativeFormat;
  /** Area free of platform chrome (profile bars, captions, buttons). */
  safe: Rect;
  /** Base unit: 1% of the shorter side, for sizes that scale with the canvas. */
  u: number;
  spec: CreativeSpec;
  brand: RenderBrand;
  palette: Palette;
  fonts: FontPair;
  photos: LoadedPhoto[];
  logo: Image | null;
  qr: Image | null;
  /** Deterministic random numbers from the spec's seed. */
  random: () => number;
}

export interface ImageTemplate {
  id: string;
  /** Number of photos used at most. */
  photoCount: number;
  needsBlur?: boolean;
  needsQr?: boolean;
  draw(scene: Scene): void;
}

export interface VideoTemplate {
  id: string;
  photoCount: number;
  needsBlur?: boolean;
  needsQr?: boolean;
  /** Length in seconds for this spec, given the beat length of the soundtrack. */
  duration(scene: Omit<Scene, "ctx">, beat: number): number;
  /** Draws the frame at time `t` seconds. */
  draw(scene: Scene, t: number, total: number, beat: number): void;
}
