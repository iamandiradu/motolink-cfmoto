import { arrowGlyph, formatDistance, formatEta } from '../format';

describe('formatDistance', () => {
  it('uses 10 m steps under 100 m', () => {
    expect(formatDistance(0, false)).toBe('0 m');
    expect(formatDistance(44, false)).toBe('40 m');
    expect(formatDistance(96, false)).toBe('100 m');
  });

  it('uses 50 m steps under 1 km', () => {
    expect(formatDistance(310, false)).toBe('300 m');
    expect(formatDistance(330, false)).toBe('350 m');
    expect(formatDistance(980, false)).toBe('1.0 km');
  });

  it('uses km above 1 km', () => {
    expect(formatDistance(1234, false)).toBe('1.2 km');
    expect(formatDistance(15400, false)).toBe('15 km');
  });

  it('uses feet then miles in imperial', () => {
    expect(formatDistance(152, true)).toBe('500 ft');
    expect(formatDistance(320, true)).toBe('0.2 mi');
    expect(formatDistance(16093, true)).toBe('10 mi');
  });

  it('treats junk as zero', () => {
    expect(formatDistance(NaN, false)).toBe('0 m');
    expect(formatDistance(-5, true)).toBe('0 ft');
  });
});

describe('arrowGlyph', () => {
  it('has a distinct glyph per kind', () => {
    const kinds = [
      'straight',
      'slightLeft',
      'left',
      'sharpLeft',
      'uturn',
      'slightRight',
      'right',
      'sharpRight',
      'arrive',
    ] as const;
    const glyphs = kinds.map(arrowGlyph);
    expect(new Set(glyphs).size).toBe(kinds.length);
    expect(arrowGlyph('left')).toBe('←');
    expect(arrowGlyph('right')).toBe('→');
  });
});

describe('formatEta', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatEta(45)).toBe('45 s');
    expect(formatEta(12 * 60 + 10)).toBe('12 min');
    expect(formatEta(3600 + 5 * 60)).toBe('1 h 05 min');
    expect(formatEta(-1)).toBe('0 s');
  });
});
