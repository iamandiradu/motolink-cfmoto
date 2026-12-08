import {
  advance,
  classifyTurn,
  createNavState,
  parseRoute,
  type LatLng,
  type NavPrompt,
  type NavState,
  type Route,
} from '../engine';

const ORIGIN: LatLng = { latitude: 45, longitude: 25 };
const M_PER_DEG_LAT = 111195;

/** Point `north` / `east` metres from the origin. */
function at(north: number, east: number): LatLng {
  return {
    latitude: ORIGIN.latitude + north / M_PER_DEG_LAT,
    longitude: ORIGIN.longitude + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.latitude * Math.PI) / 180)),
  };
}

function flat(points: LatLng[]): number[] {
  return points.flatMap((p) => [p.latitude, p.longitude]);
}

/** Polyline from `a` to `b` with a vertex every `every` metres. */
function line(a: [number, number], b: [number, number], every = 50): LatLng[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.round(len / every));
  const out: LatLng[] = [];
  for (let i = 0; i <= n; i++) {
    out.push(at(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n));
  }
  return out;
}

/** Native-shaped dictionary: north `legM`, then a second leg towards `turnTo`, then a zero-length arrive step. */
function nativeRoute(second: [number, number], legM = 1000): Record<string, unknown> {
  const leg1 = line([0, 0], [legM, 0]);
  const leg2 = line([legM, 0], second);
  const end = leg2[leg2.length - 1];
  const total = legM + Math.hypot(second[0] - legM, second[1]);
  return {
    distance: total,
    expectedTravelTime: total / 10,
    points: flat([...leg1, ...leg2.slice(1)]),
    steps: [
      { instructions: 'Head north', distance: legM, points: flat(leg1) },
      { instructions: 'Turn onto Second St', distance: total - legM, points: flat(leg2), notice: null },
      { instructions: 'Arrive at the destination', distance: 0, points: flat([end]) },
    ],
  };
}

function route(second: [number, number], legM = 1000): Route {
  const r = parseRoute(nativeRoute(second, legM));
  if (!r) throw new Error('route did not parse');
  return r;
}

function fix(north: number, east: number, extra: Partial<{ speedKmh: number; accuracyM: number }> = {}) {
  return { ...at(north, east), timestamp: 0, ...extra };
}

/** Runs fixes through the engine, collecting the states and fired prompts. */
function drive(start: NavState, fixes: ReturnType<typeof fix>[]) {
  let s = start;
  const states: NavState[] = [];
  const prompts: NavPrompt[] = [];
  for (const f of fixes) {
    s = advance(s, f);
    states.push(s);
    if (s.pendingPrompt) prompts.push(s.pendingPrompt);
  }
  return { state: s, states, prompts };
}

describe('parseRoute', () => {
  it('accepts the native shape and converts flat arrays', () => {
    const r = route([1000, 1000]);
    expect(r.steps).toHaveLength(3);
    expect(r.points[0]).toEqual(at(0, 0));
    expect(r.steps[1].notice).toBeUndefined();
    expect(r.durationS).toBeCloseTo(200);
  });

  it('keeps a notice string', () => {
    const n = nativeRoute([1000, 1000]);
    (n.steps as Record<string, unknown>[])[1].notice = 'Toll road';
    expect(parseRoute(n)?.steps[1].notice).toBe('Toll road');
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'route'],
    ['an empty object', {}],
    ['missing steps', { distance: 1, expectedTravelTime: 1, points: [45, 25, 45.1, 25] }],
    ['odd-length points', { distance: 1, expectedTravelTime: 1, points: [45, 25, 45.1], steps: [] }],
    ['a single point', { distance: 1, expectedTravelTime: 1, points: [45, 25], steps: [] }],
    ['NaN coordinates', { distance: 1, expectedTravelTime: 1, points: [45, NaN, 45.1, 25], steps: [] }],
    ['out of range latitude', { distance: 1, expectedTravelTime: 1, points: [145, 25, 45.1, 25], steps: [] }],
    ['negative distance', { distance: -1, expectedTravelTime: 1, points: [45, 25, 45.1, 25], steps: [] }],
    ['string duration', { distance: 1, expectedTravelTime: '1', points: [45, 25, 45.1, 25], steps: [] }],
    [
      'a step without instructions',
      { distance: 1, expectedTravelTime: 1, points: [45, 25, 45.1, 25], steps: [{ distance: 1, points: [] }] },
    ],
    [
      'a step with a numeric notice',
      {
        distance: 1,
        expectedTravelTime: 1,
        points: [45, 25, 45.1, 25],
        steps: [{ instructions: 'x', distance: 1, points: [], notice: 3 }],
      },
    ],
  ])('rejects %s', (_label, input) => {
    expect(parseRoute(input)).toBeNull();
  });
});

describe('turn classification', () => {
  it('maps angles to kinds at the documented thresholds', () => {
    expect(classifyTurn(0)).toBe('straight');
    expect(classifyTurn(19)).toBe('straight');
    expect(classifyTurn(30)).toBe('slightRight');
    expect(classifyTurn(-30)).toBe('slightLeft');
    expect(classifyTurn(90)).toBe('right');
    expect(classifyTurn(-90)).toBe('left');
    expect(classifyTurn(140)).toBe('sharpRight');
    expect(classifyTurn(-140)).toBe('sharpLeft');
    expect(classifyTurn(170)).toBe('uturn');
    expect(classifyTurn(-180)).toBe('uturn');
  });

  it('reads a right turn from an L-shaped route', () => {
    const s = createNavState(route([1000, 1000]));
    expect(s.maneuver.kind).toBe('right');
    expect(s.maneuver.angleDeg).toBeGreaterThan(80);
    expect(s.maneuver.angleDeg).toBeLessThan(100);
    expect(s.maneuver.instructions).toBe('Turn onto Second St');
  });

  it('reads a left turn', () => {
    const s = createNavState(route([1000, -1000]));
    expect(s.maneuver.kind).toBe('left');
    expect(s.maneuver.angleDeg).toBeLessThan(-80);
  });

  it('reads straight on', () => {
    expect(createNavState(route([2000, 0])).maneuver.kind).toBe('straight');
  });

  it('reads a U-turn', () => {
    expect(createNavState(route([500, 0])).maneuver.kind).toBe('uturn');
  });

  it('marks the last maneuver as arrive', () => {
    const s = createNavState(route([1000, 1000]));
    expect(s.geo.maneuvers[1].kind).toBe('arrive');
    expect(s.geo.maneuvers[1].instructions).toBe('Arrive at the destination');
  });
});

describe('advance', () => {
  it('tracks the step and a shrinking distance to the maneuver', () => {
    const { states } = drive(createNavState(route([1000, 1000])), [
      fix(100, 5),
      fix(400, -5),
      fix(800, 3),
      fix(1000, 300),
      fix(1000, 600),
    ]);
    expect(states.map((s) => s.stepIndex)).toEqual([0, 0, 0, 1, 1]);
    expect(states[0].distanceToManeuverM).toBeCloseTo(900, -1);
    expect(states[1].distanceToManeuverM).toBeCloseTo(600, -1);
    expect(states[2].distanceToManeuverM).toBeCloseTo(200, -1);
    expect(states[3].distanceToManeuverM).toBeCloseTo(700, -1);
    expect(states[3].maneuver.kind).toBe('arrive');
    expect(states[4].remainingM).toBeCloseTo(400, -1);
    expect(states.every((s) => !s.offRoute)).toBe(true);
  });

  it('estimates the ETA from speed with a 30 km/h floor, or the route average', () => {
    const r = route([1000, 1000]);
    const fast = advance(createNavState(r), fix(0, 0, { speedKmh: 72 }));
    expect(fast.etaS).toBeCloseTo(2000 / 20, -1);
    const slow = advance(createNavState(r), fix(0, 0, { speedKmh: 5 }));
    expect(slow.etaS).toBeCloseTo(2000 / (30 / 3.6), -1);
    const none = advance(createNavState(r), fix(0, 0));
    expect(none.etaS).toBeCloseTo(200, -1);
  });

  it('fires each prompt once, in order, then arrives', () => {
    const fixes = [];
    for (let n = 0; n <= 1000; n += 20) fixes.push(fix(n, 0));
    for (let e = 20; e <= 1000; e += 20) fixes.push(fix(1000, e));
    fixes.push(fix(1000, 1000));
    const { prompts, state } = drive(createNavState(route([1000, 1000])), fixes);
    expect(prompts.map((p) => p.id)).toEqual([
      'step0-far',
      'step0-near',
      'step0-now',
      'step1-far',
      'step1-near',
      'arrive',
    ]);
    expect(prompts[0].distanceM).toBeLessThanOrEqual(500);
    expect(prompts[0].instructions).toBe('Turn onto Second St');
    expect(prompts[2].kind).toBe('now');
    expect(prompts[2].distanceM).toBeLessThanOrEqual(30);
    expect(state.arrived).toBe(true);
  });

  it('skips the far prompt on a short step', () => {
    const fixes = [];
    for (let n = 0; n <= 500; n += 20) fixes.push(fix(n, 0));
    const { prompts } = drive(createNavState(route([500, 500], 500)), fixes);
    expect(prompts.map((p) => p.kind)).toEqual(['near', 'now']);
  });

  it('is not off route after two bad fixes', () => {
    const { state, prompts } = drive(createNavState(route([1000, 1000])), [
      fix(100, 0),
      fix(200, 200),
      fix(300, 200),
    ]);
    expect(state.offRoute).toBe(false);
    expect(prompts).toHaveLength(0);
  });

  it('goes off route after three bad fixes and prompts once', () => {
    const { states, prompts } = drive(createNavState(route([1000, 1000])), [
      fix(100, 0),
      fix(200, 200),
      fix(300, 200),
      fix(400, 200),
      fix(500, 200),
    ]);
    expect(states.map((s) => s.offRoute)).toEqual([false, false, false, true, true]);
    expect(prompts.map((p) => p.kind)).toEqual(['offRoute']);
    // Progress stays at the last good match.
    expect(states[4].alongM).toBeCloseTo(100, -1);
  });

  it('widens the off-route threshold when accuracy is poor', () => {
    const { state } = drive(createNavState(route([1000, 1000])), [
      fix(100, 80, { accuracyM: 50 }),
      fix(200, 80, { accuracyM: 50 }),
      fix(300, 80, { accuracyM: 50 }),
    ]);
    expect(state.offRoute).toBe(false);
  });

  it('clears off route when the rider is back on the line', () => {
    const { state } = drive(createNavState(route([1000, 1000])), [
      fix(200, 200),
      fix(300, 200),
      fix(400, 200),
      fix(500, 0),
    ]);
    expect(state.offRoute).toBe(false);
    expect(state.alongM).toBeCloseTo(500, -1);
  });

  it('finds the rider far ahead of the search window', () => {
    // 2 km leg with a vertex every 5 m; the second fix jumps well past the window.
    const leg1 = line([0, 0], [2000, 0], 5);
    const leg2 = line([2000, 0], [2000, 500], 5);
    const r = parseRoute({
      distance: 2500,
      expectedTravelTime: 250,
      points: flat([...leg1, ...leg2.slice(1)]),
      steps: [
        { instructions: 'Head north', distance: 2000, points: flat(leg1) },
        { instructions: 'Turn right', distance: 500, points: flat(leg2) },
      ],
    });
    if (!r) throw new Error('route did not parse');
    const { state } = drive(createNavState(r), [fix(0, 0), fix(1800, 0)]);
    expect(state.offRoute).toBe(false);
    expect(state.alongM).toBeCloseTo(1800, -1);
  });

  it('arrives within 30 m of the end and stays arrived', () => {
    const s = createNavState(route([1000, 1000]));
    const near = advance(s, fix(1000, 960));
    expect(near.arrived).toBe(false);
    const there = advance(near, fix(1000, 980));
    expect(there.arrived).toBe(true);
    expect(there.pendingPrompt?.kind).toBe('arrive');
    expect(there.remainingM).toBe(0);
    const after = advance(there, fix(1000, 990));
    expect(after.arrived).toBe(true);
    expect(after.pendingPrompt).toBeNull();
  });
});
