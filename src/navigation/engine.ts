// Turn-by-turn navigation core: parses the MapKit route from the native module
// and follows the rider along it fix by fix. Pure and deterministic so it can be
// unit tested and run from a background location callback.

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface RouteStep {
  /** What to do at the start of this step ("Turn right onto Main St"). */
  instructions: string;
  /** Length of the step as reported by MapKit, in metres. */
  distanceM: number;
  points: LatLng[];
  notice?: string;
}

export interface Route {
  distanceM: number;
  durationS: number;
  points: LatLng[];
  steps: RouteStep[];
}

export type ManeuverKind =
  | 'straight'
  | 'slightLeft'
  | 'left'
  | 'sharpLeft'
  | 'uturn'
  | 'slightRight'
  | 'right'
  | 'sharpRight'
  | 'arrive';

export interface Maneuver {
  kind: ManeuverKind;
  /** Signed turn angle: positive is right, negative is left, 0 for arrive. */
  angleDeg: number;
  /** Instructions for the maneuver (the text of the step it leads into). */
  instructions: string;
  notice?: string;
  point: LatLng;
}

export type PromptKind = 'far' | 'near' | 'now' | 'arrive' | 'offRoute';

export interface NavPrompt {
  /** Stable per maneuver and kind, so the caller can dedupe if it wants. */
  id: string;
  kind: PromptKind;
  distanceM: number;
  instructions: string;
}

export interface NavFix {
  latitude: number;
  longitude: number;
  speedKmh?: number;
  accuracyM?: number;
  timestamp: number;
}

/** Route data precomputed once per route; treat as opaque. */
export interface RouteGeometry {
  pts: LatLng[];
  /** Distance along the route at each vertex, metres. */
  cum: number[];
  totalM: number;
  /** Distance along the route at the end of each step. */
  stepEnd: number[];
  /** Maneuver at the end of each step. */
  maneuvers: Maneuver[];
  /** Step length measured on the geometry, metres. */
  stepLen: number[];
  avgSpeedMps: number;
}

export interface NavState {
  route: Route;
  geo: RouteGeometry;
  /** Step being driven; the next maneuver is at its end. */
  stepIndex: number;
  maneuver: Maneuver;
  distanceToManeuverM: number;
  remainingM: number;
  etaS: number;
  alongM: number;
  distanceFromRouteM: number;
  offRoute: boolean;
  arrived: boolean;
  /** Prompt produced by the latest fix, or null. Fires once. */
  pendingPrompt: NavPrompt | null;
  // Internal bookkeeping.
  segIndex: number;
  badFixes: number;
  promptStage: number;
  promptStep: number;
  offRouteEpisodes: number;
  hasFix: boolean;
}

// Turn classification by absolute bearing change, degrees.
export const STRAIGHT_MAX_DEG = 20;
export const SLIGHT_MAX_DEG = 45;
export const NORMAL_MAX_DEG = 120;
export const SHARP_MAX_DEG = 165;
// Bearings are measured this far before and after the maneuver point so a
// short kink in the polyline does not decide the turn.
export const BEARING_SAMPLE_M = 25;

export const OFF_ROUTE_M = 60;
export const OFF_ROUTE_FIXES = 3;
export const ARRIVE_M = 30;

export const PROMPT_FAR_M = 500;
export const PROMPT_NEAR_M = 150;
export const PROMPT_NOW_M = 30;
// "In 500 m" only makes sense if the step gives the rider time to hear it
// before the "in 150 m" one.
export const PROMPT_FAR_MIN_STEP_M = 800;

export const MIN_ETA_SPEED_KMH = 30;

// Window of segments searched around the last match, so a long route costs
// the same per fix as a short one.
const SEARCH_BACK = 3;
const SEARCH_AHEAD = 80;

const EARTH_R = 6371000;
const RAD = Math.PI / 180;

// ---------- parsing ----------

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parsePoints(v: unknown): LatLng[] | null {
  if (!Array.isArray(v) || v.length % 2 !== 0) return null;
  const out: LatLng[] = [];
  for (let i = 0; i < v.length; i += 2) {
    const lat: unknown = v[i];
    const lon: unknown = v[i + 1];
    if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    out.push({ latitude: lat, longitude: lon });
  }
  return out;
}

/** Validates the native `planRoute` dictionary; null if anything is malformed. */
export function parseRoute(native: unknown): Route | null {
  if (typeof native !== 'object' || native === null) return null;
  const o = native as Record<string, unknown>;
  if (!isNum(o.distance) || o.distance < 0) return null;
  if (!isNum(o.expectedTravelTime) || o.expectedTravelTime < 0) return null;
  const points = parsePoints(o.points);
  if (!points || points.length < 2) return null;
  if (!Array.isArray(o.steps)) return null;
  const steps: RouteStep[] = [];
  for (const raw of o.steps as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return null;
    const s = raw as Record<string, unknown>;
    if (typeof s.instructions !== 'string') return null;
    if (!isNum(s.distance) || s.distance < 0) return null;
    if (s.notice !== undefined && s.notice !== null && typeof s.notice !== 'string') return null;
    const sp = parsePoints(s.points);
    if (!sp) return null;
    const step: RouteStep = { instructions: s.instructions, distanceM: s.distance, points: sp };
    if (typeof s.notice === 'string' && s.notice.length > 0) step.notice = s.notice;
    steps.push(step);
  }
  return { distanceM: o.distance, durationS: o.expectedTravelTime, points, steps };
}

// ---------- geometry helpers ----------

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = (b.latitude - a.latitude) * RAD;
  const dLon = (b.longitude - a.longitude) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * RAD) * Math.cos(b.latitude * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearingDeg(a: LatLng, b: LatLng): number {
  const la1 = a.latitude * RAD;
  const la2 = b.latitude * RAD;
  const dLon = (b.longitude - a.longitude) * RAD;
  const y = Math.sin(dLon) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Normalises an angle to (-180, 180]. */
function wrap180(d: number): number {
  let x = ((d + 180) % 360 + 360) % 360 - 180;
  if (x === -180) x = 180;
  return x;
}

/** Signed angle → maneuver kind, using the threshold constants above. */
export function classifyTurn(angleDeg: number): ManeuverKind {
  const a = Math.abs(angleDeg);
  if (a < STRAIGHT_MAX_DEG) return 'straight';
  if (a >= SHARP_MAX_DEG) return 'uturn';
  const right = angleDeg > 0;
  if (a < SLIGHT_MAX_DEG) return right ? 'slightRight' : 'slightLeft';
  if (a < NORMAL_MAX_DEG) return right ? 'right' : 'left';
  return right ? 'sharpRight' : 'sharpLeft';
}

function pointAt(geo: { pts: LatLng[]; cum: number[] }, along: number): LatLng {
  const { pts, cum } = geo;
  if (along <= 0) return pts[0];
  const last = pts.length - 1;
  if (along >= cum[last]) return pts[last];
  // Binary search for the segment containing `along`.
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= along) lo = mid;
    else hi = mid;
  }
  const len = cum[hi] - cum[lo];
  const t = len > 0 ? (along - cum[lo]) / len : 0;
  return {
    latitude: pts[lo].latitude + (pts[hi].latitude - pts[lo].latitude) * t,
    longitude: pts[lo].longitude + (pts[hi].longitude - pts[lo].longitude) * t,
  };
}

interface Match {
  seg: number;
  t: number;
  distM: number;
}

/** Projects `p` onto segment i using a local flat approximation (fine at segment scale). */
function projectOnSegment(pts: LatLng[], i: number, p: LatLng): Match {
  const a = pts[i];
  const b = pts[i + 1];
  const k = Math.cos(p.latitude * RAD) * RAD * EARTH_R;
  const ax = (a.longitude - p.longitude) * k;
  const ay = (a.latitude - p.latitude) * RAD * EARTH_R;
  const bx = (b.longitude - p.longitude) * k;
  const by = (b.latitude - p.latitude) * RAD * EARTH_R;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { seg: i, t, distM: Math.sqrt(x * x + y * y) };
}

function bestMatch(pts: LatLng[], p: LatLng, from: number, to: number): Match {
  let best: Match = { seg: from, t: 0, distM: Infinity };
  for (let i = from; i <= to; i++) {
    const m = projectOnSegment(pts, i, p);
    if (m.distM < best.distM) best = m;
  }
  return best;
}

// ---------- route preparation ----------

/** Precomputes the geometry, step boundaries and maneuvers for a route. */
export function buildGeometry(route: Route): RouteGeometry {
  // Concatenate step polylines so step boundaries fall on known vertices.
  // Without usable steps the whole route is treated as a single step.
  const usable = route.steps.some((s) => s.points.length > 0);
  const steps: RouteStep[] = usable
    ? route.steps
    : [{ instructions: '', distanceM: route.distanceM, points: route.points }];

  const pts: LatLng[] = [];
  const cum: number[] = [];
  const stepEnd: number[] = [];
  for (const step of steps) {
    for (const p of step.points) {
      const prev = pts[pts.length - 1];
      if (prev && prev.latitude === p.latitude && prev.longitude === p.longitude) continue;
      cum.push(prev ? cum[cum.length - 1] + haversineM(prev, p) : 0);
      pts.push(p);
    }
    stepEnd.push(cum.length > 0 ? cum[cum.length - 1] : 0);
  }
  if (pts.length === 1) {
    // Degenerate route: duplicate the point so there is one zero-length segment.
    pts.push(pts[0]);
    cum.push(0);
  }
  const totalM = cum[cum.length - 1];

  const stepLen = stepEnd.map((end, i) => end - (i > 0 ? stepEnd[i - 1] : 0));
  const geo = { pts, cum };
  const maneuvers: Maneuver[] = stepEnd.map((end, i) => {
    const next = steps[i + 1];
    const point = pointAt(geo, end);
    const instructions = next ? next.instructions : steps[i].instructions;
    const notice = next ? next.notice : undefined;
    // A maneuver at the end of the line is the destination, whatever MapKit
    // put in a trailing zero-length "arrive" step.
    if (end >= totalM - 1) {
      return { kind: 'arrive', angleDeg: 0, instructions, notice, point };
    }
    const before = pointAt(geo, Math.max(0, end - BEARING_SAMPLE_M));
    const after = pointAt(geo, Math.min(totalM, end + BEARING_SAMPLE_M));
    const angle = Math.round(wrap180(bearingDeg(point, after) - bearingDeg(before, point)));
    return { kind: classifyTurn(angle), angleDeg: angle, instructions, notice, point };
  });

  const avgSpeedMps = route.durationS > 0 ? route.distanceM / route.durationS : 0;
  return { pts, cum, totalM, stepEnd, maneuvers, stepLen, avgSpeedMps };
}

function stepAt(geo: RouteGeometry, along: number): number {
  // First step whose end lies ahead; zero-length steps are skipped naturally.
  for (let i = 0; i < geo.stepEnd.length; i++) {
    if (geo.stepEnd[i] > along + 0.5) return i;
  }
  return geo.stepEnd.length - 1;
}

function etaFor(geo: RouteGeometry, remainingM: number, speedKmh?: number): number {
  let mps: number;
  if (speedKmh !== undefined && Number.isFinite(speedKmh) && speedKmh >= 0) {
    mps = Math.max(speedKmh, MIN_ETA_SPEED_KMH) / 3.6;
  } else if (geo.avgSpeedMps > 0) {
    mps = geo.avgSpeedMps;
  } else {
    mps = MIN_ETA_SPEED_KMH / 3.6;
  }
  return remainingM / mps;
}

/** Initial state for a freshly planned route, before any fix. */
export function createNavState(route: Route): NavState {
  const geo = buildGeometry(route);
  return {
    route,
    geo,
    stepIndex: 0,
    maneuver: geo.maneuvers[0],
    distanceToManeuverM: geo.stepEnd[0],
    remainingM: geo.totalM,
    etaS: route.durationS > 0 ? route.durationS : etaFor(geo, geo.totalM),
    alongM: 0,
    distanceFromRouteM: 0,
    offRoute: false,
    arrived: false,
    pendingPrompt: null,
    segIndex: 0,
    badFixes: 0,
    promptStage: 0,
    promptStep: 0,
    offRouteEpisodes: 0,
    hasFix: false,
  };
}

// ---------- state machine ----------

const STAGE_FAR = 1;
const STAGE_NEAR = 2;
const STAGE_NOW = 3;

/** Feeds one location fix into the navigation state and returns the new state. */
export function advance(state: NavState, fix: NavFix): NavState {
  if (state.arrived) return { ...state, pendingPrompt: null };

  const { geo } = state;
  const p: LatLng = { latitude: fix.latitude, longitude: fix.longitude };
  const lastSeg = geo.pts.length - 2;

  // Match near the previous position; fall back to the whole line when the
  // rider is not near that window (first fix, rejoining after a detour).
  const from = state.hasFix ? Math.max(0, state.segIndex - SEARCH_BACK) : 0;
  const to = Math.min(lastSeg, state.segIndex + SEARCH_AHEAD);
  let match = bestMatch(geo.pts, p, from, to);
  const threshold =
    fix.accuracyM !== undefined && Number.isFinite(fix.accuracyM)
      ? Math.max(OFF_ROUTE_M, 2 * fix.accuracyM)
      : OFF_ROUTE_M;
  if (match.distM > threshold && (from > 0 || to < lastSeg)) {
    const global = bestMatch(geo.pts, p, 0, lastSeg);
    if (global.distM < match.distM) match = global;
  }

  const onRoute = match.distM <= threshold;
  const badFixes = onRoute ? 0 : state.badFixes + 1;
  const offRoute = badFixes >= OFF_ROUTE_FIXES;

  let next: NavState = { ...state, hasFix: true, badFixes, offRoute, distanceFromRouteM: match.distM, pendingPrompt: null };

  // Arrival is judged on the raw position, so it works even if matching is off.
  const end = geo.pts[geo.pts.length - 1];
  const toEnd = haversineM(p, end);

  if (onRoute) {
    const segLen = geo.cum[match.seg + 1] - geo.cum[match.seg];
    const along = geo.cum[match.seg] + segLen * match.t;
    const stepIndex = stepAt(geo, along);
    const distanceToManeuverM = Math.max(0, geo.stepEnd[stepIndex] - along);
    const remainingM = Math.max(0, geo.totalM - along);
    next = {
      ...next,
      segIndex: match.seg,
      alongM: along,
      stepIndex,
      maneuver: geo.maneuvers[stepIndex],
      distanceToManeuverM,
      remainingM,
      etaS: etaFor(geo, remainingM, fix.speedKmh),
    };
  } else {
    // Keep the last matched progress; refresh the ETA from the latest speed.
    next = { ...next, etaS: etaFor(geo, state.remainingM, fix.speedKmh) };
  }

  if (toEnd <= ARRIVE_M) {
    return {
      ...next,
      arrived: true,
      offRoute: false,
      badFixes: 0,
      remainingM: 0,
      distanceToManeuverM: 0,
      etaS: 0,
      pendingPrompt: {
        id: 'arrive',
        kind: 'arrive',
        distanceM: toEnd,
        instructions: geo.maneuvers[geo.maneuvers.length - 1].instructions,
      },
    };
  }

  if (offRoute) {
    if (!state.offRoute) {
      const episode = state.offRouteEpisodes + 1;
      next = {
        ...next,
        offRouteEpisodes: episode,
        pendingPrompt: { id: `offRoute-${episode}`, kind: 'offRoute', distanceM: match.distM, instructions: '' },
      };
    }
    return next;
  }
  if (!onRoute) return next;

  // Prompts: at most one per fix, each stage once per step. If the rider
  // skips past a stage (late first fix, short step) only the most urgent
  // eligible one fires.
  let promptStage = next.stepIndex === state.promptStep ? state.promptStage : 0;
  const d = next.distanceToManeuverM;
  const m = next.maneuver;
  let stage = 0;
  if (d <= PROMPT_NOW_M) stage = m.kind === 'arrive' ? 0 : STAGE_NOW; // arrival has its own prompt
  else if (d <= PROMPT_NEAR_M) stage = STAGE_NEAR;
  else if (d <= PROMPT_FAR_M && geo.stepLen[next.stepIndex] >= PROMPT_FAR_MIN_STEP_M) stage = STAGE_FAR;

  if (stage > promptStage) {
    const kind: PromptKind = stage === STAGE_NOW ? 'now' : stage === STAGE_NEAR ? 'near' : 'far';
    next = {
      ...next,
      pendingPrompt: { id: `step${next.stepIndex}-${kind}`, kind, distanceM: d, instructions: m.instructions },
    };
    promptStage = stage;
  }
  return { ...next, promptStage, promptStep: next.stepIndex };
}
