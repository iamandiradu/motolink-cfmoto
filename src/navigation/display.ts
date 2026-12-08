/**
 * What the dash shows while MotoLink navigates: the drawn turn card, and the
 * three strip texts the broadcast extension draws large when the locked
 * screen goes quiet. Pure; texts that need translating come in as labels.
 */
import type { NativeDashCard } from '../../modules/moto-link';
import type { NavState } from './engine';
import { arrowGlyph, formatDistance, formatEta } from './format';

export interface NavLabels {
  arrived: string;
  rerouting: string;
  destination: string;
}

export interface NavDisplay {
  card: NativeDashCard;
  strip: { left: string; center: string; right: string };
}

const ACCENT = 0x00aeef;

export function navDisplay(nav: NavState, imperial: boolean, labels: NavLabels, destinationName: string): NavDisplay {
  const base = { angle: 0, footer: '', accent: ACCENT, probe: false };
  if (nav.arrived) {
    return {
      card: { ...base, arrow: 'arrive', big: labels.arrived, line1: destinationName, line2: '' },
      strip: { left: `${arrowGlyph('arrive')} ${labels.arrived}`, center: destinationName, right: '' },
    };
  }
  const remaining = `${formatDistance(nav.remainingM, imperial)} · ${formatEta(nav.etaS)}`;
  if (nav.offRoute) {
    return {
      card: { ...base, arrow: null, big: labels.rerouting, line1: destinationName, line2: remaining },
      strip: { left: labels.rerouting, center: destinationName, right: remaining },
    };
  }
  const { maneuver } = nav;
  const distance = formatDistance(nav.distanceToManeuverM, imperial);
  const instructions = maneuver.instructions || labels.destination;
  let arrow: NativeDashCard['arrow'] = 'turn';
  if (maneuver.kind === 'arrive') arrow = 'arrive';
  else if (maneuver.kind === 'uturn') arrow = maneuver.angleDeg < 0 ? 'uturnLeft' : 'uturnRight';
  return {
    card: { ...base, arrow, angle: Math.round(maneuver.angleDeg), big: distance, line1: instructions, line2: remaining },
    strip: { left: `${arrowGlyph(maneuver.kind)} ${distance}`, center: instructions, right: remaining },
  };
}
