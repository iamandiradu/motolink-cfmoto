import { createNavState, parseRoute } from '../engine';
import { navDisplay } from '../display';

const labels = { arrived: 'Arrived', rerouting: 'Rerouting', destination: 'Destination' };

// North 1 km, then east 1 km: one right turn.
function lRoute() {
  const north = [44.0, 26.0, 44.009, 26.0];
  const east = [44.009, 26.0, 44.009, 26.0125];
  return parseRoute({
    distance: 2000,
    expectedTravelTime: 200,
    points: [...north, ...east.slice(2)],
    steps: [
      { instructions: 'Head north', distance: 1000, points: north },
      { instructions: 'Turn right onto Strada Test', distance: 1000, points: east },
    ],
  });
}

describe('navDisplay', () => {
  it('shows the next turn with an arrow angle and distance', () => {
    const route = lRoute();
    expect(route).not.toBeNull();
    const nav = createNavState(route!);
    const display = navDisplay(nav, false, labels, 'Home');
    expect(display.card.arrow).toBe('turn');
    expect(display.card.angle).toBeGreaterThan(45);
    expect(display.card.line1).toBe('Turn right onto Strada Test');
    expect(display.strip.center).toBe('Turn right onto Strada Test');
    expect(display.card.probe).toBe(false);
  });

  it('shows arrival and rerouting', () => {
    const nav = createNavState(lRoute()!);
    expect(navDisplay({ ...nav, arrived: true }, false, labels, 'Home').card.arrow).toBe('arrive');
    const off = navDisplay({ ...nav, offRoute: true }, false, labels, 'Home');
    expect(off.card.big).toBe('Rerouting');
    expect(off.card.arrow).toBeNull();
  });
});
