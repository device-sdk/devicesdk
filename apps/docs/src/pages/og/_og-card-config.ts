/**
 * Shared visual config for build-time OG cards.
 *
 * Edit this file to retune generated card colors, spacing, and fonts. Both
 * the per-page endpoint (`og/[...slug].ts`) and the homepage fallback
 * (`og.png.ts`) spread this object into `astro-og-canvas`.
 *
 * Leading underscore tells Astro to skip routing for this file — it sits
 * inside `src/pages/` to be next to its consumers, but it's not a route.
 */

import type { OGImageOptions } from "astro-og-canvas";

export const ogCardConfig = {
  logo: { path: "./src/pages/og/_logo.png", size: [72] },
  bgGradient: [[0, 0, 0]],
  padding: 88,
  fonts: ["./public/fonts/Geist-SemiBold.ttf", "./public/fonts/Geist-Regular.ttf"],
  font: {
    title: {
      color: [237, 237, 237],
      size: 76,
      weight: "SemiBold",
      families: ["Geist"],
      lineHeight: 1.1,
    },
    description: {
      color: [161, 161, 161],
      size: 34,
      weight: "Normal",
      families: ["Geist"],
      lineHeight: 1.4,
    },
  },
  format: "PNG",
} satisfies Partial<OGImageOptions>;
