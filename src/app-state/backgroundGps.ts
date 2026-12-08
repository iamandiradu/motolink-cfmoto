/**
 * When GPS should keep running in the background. Pure.
 *
 * Background GPS costs battery and shows the blue location pill, so it is on
 * only during a ride: while the app is trying to reach the dash or is on it,
 * while the screen is mirrored, or while the rider records a ride.
 */
import type { LinkState } from '../protocol/session';

export interface RideActivity {
  linkState: LinkState;
  mirroring: boolean;
  recording: boolean;
}

export function wantsBackgroundGps({ linkState, mirroring, recording }: RideActivity): boolean {
  return linkState !== 'idle' || mirroring || recording;
}
