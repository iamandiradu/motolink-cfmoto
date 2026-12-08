// Display helpers for navigation. Pure; no localisation here (units only).

import type { ManeuverKind } from './engine';

const M_PER_MI = 1609.344;
const FT_PER_M = 3.28084;

/**
 * Formats a distance for the dash. Metric: 10 m steps under 100 m, 50 m steps
 * under 1 km, then km with one decimal (no decimal from 10 km). Imperial: feet
 * (rounded to 50 ft) under 0.1 mi, then miles with one decimal.
 */
export function formatDistance(m: number, imperial: boolean): string {
  const d = Number.isFinite(m) ? Math.max(0, m) : 0;
  if (imperial) {
    const mi = d / M_PER_MI;
    if (mi < 0.1) {
      const ft = Math.round((d * FT_PER_M) / 50) * 50;
      return `${ft} ft`;
    }
    return oneDecimalUnder10(mi, 'mi');
  }
  if (d < 100) return `${Math.round(d / 10) * 10} m`;
  if (d < 1000) {
    const r = Math.round(d / 50) * 50;
    if (r < 1000) return `${r} m`;
  }
  return oneDecimalUnder10(d / 1000, 'km');
}

// Rounds first so 9.96 shows as "10 km", not "10.0 km".
function oneDecimalUnder10(v: number, unit: string): string {
  const tenths = Math.round(v * 10) / 10;
  return tenths < 10 ? `${tenths.toFixed(1)} ${unit}` : `${Math.round(v)} ${unit}`;
}

// Glyphs from the Arrows block plus U+2B8C (U-turn) and U+2691 (flag). The
// last two depend on font fallback; check them on the dash renderer.
const GLYPHS: Record<ManeuverKind, string> = {
  straight: '↑', // ↑
  slightLeft: '↖', // ↖
  left: '←', // ←
  sharpLeft: '↰', // ↰
  uturn: '⮌', // ⮌
  slightRight: '↗', // ↗
  right: '→', // →
  sharpRight: '↱', // ↱
  arrive: '⚑', // ⚑
};

export function arrowGlyph(kind: ManeuverKind): string {
  return GLYPHS[kind];
}

/** "45 s" under a minute, "12 min" under an hour, then "1 h 05 min". */
export function formatEta(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  if (s < 60) return `${s} s`;
  const totalMin = Math.round(s / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return `${h} h ${String(min).padStart(2, '0')} min`;
}
