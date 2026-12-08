/**
 * Lock-screen probe: a drawn test card for the dash and a short report of what
 * the encoder did since the last report. Pure.
 *
 * The question it answers: once the phone is locked, does the app (or the
 * broadcast extension) still get frames encoded and onto the dash? The card
 * shows two clocks. The native one is drawn with every frame; the JavaScript
 * one only moves while JavaScript runs. Both moving on the dash with the phone
 * locked means everything is alive.
 */
import type { NativeDashCard, NativeLabStats } from '../../modules/moto-link';

export function clockText(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function probeCard(input: { speedKmh: number | null; imperial: boolean; now: Date; title: string }): NativeDashCard {
  const speed =
    input.speedKmh === null
      ? '--'
      : String(Math.round(input.imperial ? input.speedKmh * 0.621371 : input.speedKmh));
  return {
    arrow: null,
    angle: 0,
    big: `${speed} ${input.imperial ? 'mph' : 'km/h'}`,
    line1: input.title,
    line2: `JS ${clockText(input.now)}`,
    footer: '',
    accent: 0xe0242b,
    probe: true,
  };
}

/** One log line: counts since the previous report, plus totals that matter. */
export function probeReport(previous: NativeLabStats | null, next: NativeLabStats, appState: string): string {
  const delta = (key: keyof NativeLabStats) => {
    const before = previous ? Number(previous[key]) : 0;
    return Math.max(0, Number(next[key]) - before);
  };
  const parts = [
    `probe ${appState}${next.background ? ' (bg)' : ''}`,
    `card +${delta('cardFrames')}`,
    `encoded +${delta('encoded')}`,
    `failed +${delta('failed')}`,
    `mirror +${delta('mirrorFrames')}`,
    `sent +${delta('framesSent')}`,
  ];
  if (delta('rebuilt') > 0) parts.push(`rebuilt +${delta('rebuilt')}`);
  if (next.lastError !== 0) parts.push(`last error ${next.lastError}`);
  return parts.join(', ');
}

/** Same card as last time: nothing to send. */
export function sameCard(a: NativeDashCard | null, b: NativeDashCard | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.arrow === b.arrow &&
    a.angle === b.angle &&
    a.big === b.big &&
    a.line1 === b.line1 &&
    a.line2 === b.line2 &&
    a.footer === b.footer &&
    a.accent === b.accent &&
    a.probe === b.probe
  );
}
