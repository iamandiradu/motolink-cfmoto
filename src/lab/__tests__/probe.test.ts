import type { NativeLabStats } from '../../../modules/moto-link';
import { clockText, probeCard, probeReport, sameCard } from '../probe';

const stats = (patch: Partial<NativeLabStats> = {}): NativeLabStats => ({
  background: false,
  cardFrames: 0,
  submitted: 0,
  encoded: 0,
  failed: 0,
  rebuilt: 0,
  lastError: 0,
  mirrorFrames: 0,
  framesSent: 0,
  ...patch,
});

describe('probe card', () => {
  it('shows speed and the JavaScript clock', () => {
    const card = probeCard({ speedKmh: 51.6, imperial: false, now: new Date(2026, 10, 20, 9, 5, 7), title: 'PROBE' });
    expect(card.big).toBe('52 km/h');
    expect(card.line2).toBe('JS 09:05:07');
    expect(card.probe).toBe(true);
  });

  it('shows dashes without GPS and converts to mph', () => {
    expect(probeCard({ speedKmh: null, imperial: false, now: new Date(), title: '' }).big).toBe('-- km/h');
    expect(probeCard({ speedKmh: 100, imperial: true, now: new Date(), title: '' }).big).toBe('62 mph');
  });

  it('pads the clock', () => {
    expect(clockText(new Date(2026, 0, 1, 1, 2, 3))).toBe('01:02:03');
  });
});

describe('probe report', () => {
  it('reports counts since the previous report', () => {
    const line = probeReport(
      stats({ cardFrames: 10, encoded: 10, framesSent: 8 }),
      stats({ cardFrames: 30, encoded: 25, failed: 5, framesSent: 20, background: true, lastError: -12903 }),
      'background',
    );
    expect(line).toBe('probe background (bg), card +20, encoded +15, failed +5, mirror +0, sent +12, last error -12903');
  });

  it('mentions rebuilt sessions only when there were some', () => {
    expect(probeReport(null, stats({ rebuilt: 1 }), 'active')).toContain('rebuilt +1');
    expect(probeReport(null, stats(), 'active')).not.toContain('rebuilt');
  });

  it('never goes negative after a native restart', () => {
    expect(probeReport(stats({ encoded: 50 }), stats({ encoded: 3 }), 'active')).toContain('encoded +0');
  });
});

describe('sameCard', () => {
  it('compares every field', () => {
    const card = probeCard({ speedKmh: 10, imperial: false, now: new Date(0), title: 'x' });
    expect(sameCard(card, { ...card })).toBe(true);
    expect(sameCard(card, { ...card, big: 'y' })).toBe(false);
    expect(sameCard(null, null)).toBe(true);
    expect(sameCard(card, null)).toBe(false);
  });
});
