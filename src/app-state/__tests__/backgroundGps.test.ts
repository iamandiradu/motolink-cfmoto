import { wantsBackgroundGps } from '../backgroundGps';

describe('wantsBackgroundGps', () => {
  it('is off when nothing is happening', () => {
    expect(wantsBackgroundGps({ linkState: 'idle', mirroring: false, recording: false })).toBe(false);
  });

  it('is on while the app looks for or talks to the dash', () => {
    expect(wantsBackgroundGps({ linkState: 'searching', mirroring: false, recording: false })).toBe(true);
    expect(wantsBackgroundGps({ linkState: 'streaming', mirroring: false, recording: false })).toBe(true);
  });

  it('is on while mirroring or recording without a link', () => {
    expect(wantsBackgroundGps({ linkState: 'idle', mirroring: true, recording: false })).toBe(true);
    expect(wantsBackgroundGps({ linkState: 'idle', mirroring: false, recording: true })).toBe(true);
  });
});
