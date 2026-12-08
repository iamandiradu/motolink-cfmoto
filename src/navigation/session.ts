/**
 * MotoLink's own navigation, as a tiny external store: search a place, plan a
 * MapKit route from the current position, then follow it with GPS fixes and
 * speak the turns. It runs in JavaScript, which keeps running while the phone
 * is locked because background GPS keeps the app alive during a ride.
 */
import { useSyncExternalStore } from 'react';

import { MotoLink, NativePlace } from '../../modules/moto-link';
import { say } from '../comfort/speech';
import { t } from '../i18n';
import type { MetricsSample } from '../metrics/trip';
import { NavPrompt, NavState, advance, createNavState, parseRoute } from './engine';
import { NavDisplay, navDisplay } from './display';
import { formatDistance } from './format';

export type NavPhase = 'idle' | 'searching' | 'planning' | 'ready' | 'navigating' | 'arrived';

export interface NavigationState {
  phase: NavPhase;
  results: NativePlace[];
  destination: NativePlace | null;
  nav: NavState | null;
  error: string | null;
}

/** An off-route rider is re-planned at most this often. */
const REROUTE_EVERY_MS = 15_000;

let state: NavigationState = { phase: 'idle', results: [], destination: null, nav: null, error: null };
const listeners = new Set<() => void>();
let lastPosition: { latitude: number; longitude: number } | null = null;
let imperialUnits = false;
let lastRerouteAt = 0;

function set(next: Partial<NavigationState>): void {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function getNavigationState(): NavigationState {
  return state;
}

export function subscribeNavigation(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNavigation(): NavigationState {
  return useSyncExternalStore(subscribeNavigation, getNavigationState);
}

export async function searchPlaces(query: string): Promise<void> {
  const text = query.trim();
  if (!text) return;
  set({ phase: 'searching', error: null });
  try {
    const results = await MotoLink.searchPlaces(text, lastPosition?.latitude ?? null, lastPosition?.longitude ?? null);
    set({ phase: 'idle', results });
  } catch (error) {
    set({ phase: 'idle', results: [], error: String(error) });
  }
}

/** Plans a route from where the phone is now. */
export async function chooseDestination(place: NativePlace): Promise<void> {
  if (!lastPosition) {
    set({ error: t('nav.noFix') });
    return;
  }
  set({ phase: 'planning', destination: place, error: null });
  const nav = await plan(place);
  if (nav) set({ phase: 'ready', nav });
  else set({ phase: 'idle' });
}

async function plan(place: NativePlace): Promise<NavState | null> {
  if (!lastPosition) return null;
  try {
    const raw = await MotoLink.planRoute(lastPosition.latitude, lastPosition.longitude, place.latitude, place.longitude);
    const route = parseRoute(raw);
    if (!route) {
      set({ error: t('nav.noRoute') });
      return null;
    }
    return createNavState(route);
  } catch (error) {
    set({ error: String(error) });
    return null;
  }
}

export function startNavigation(): void {
  if (!state.nav) return;
  set({ phase: 'navigating', error: null });
  say(t('nav.started', { name: state.destination?.name ?? '' }), { enabled: true });
}

export function stopNavigation(): void {
  set({ phase: 'idle', nav: null, destination: null, error: null });
}

/** Every GPS fix comes through here. Cheap when not navigating. */
export function feedNavigation(sample: MetricsSample, imperial: boolean): void {
  imperialUnits = imperial;
  if (sample.latitude === undefined || sample.longitude === undefined) return;
  lastPosition = { latitude: sample.latitude, longitude: sample.longitude };
  if (state.phase !== 'navigating' || !state.nav) return;
  const nav = advance(state.nav, {
    latitude: sample.latitude,
    longitude: sample.longitude,
    speedKmh: sample.speedKmh,
    accuracyM: sample.accuracyM,
    timestamp: sample.timestamp,
  });
  set({ nav, phase: nav.arrived ? 'arrived' : 'navigating' });
  if (nav.pendingPrompt) speak(nav.pendingPrompt);
  if (nav.offRoute) void reroute();
}

async function reroute(): Promise<void> {
  const now = Date.now();
  if (!state.destination || now - lastRerouteAt < REROUTE_EVERY_MS) return;
  lastRerouteAt = now;
  const fresh = await plan(state.destination);
  if (fresh && state.phase === 'navigating') set({ nav: fresh });
}

function speak(prompt: NavPrompt): void {
  const distance = formatDistance(prompt.distanceM, imperialUnits);
  const instructions = prompt.instructions;
  const text =
    prompt.kind === 'arrive'
      ? t('nav.promptArrive')
      : prompt.kind === 'offRoute'
        ? t('nav.promptOffRoute')
        : prompt.kind === 'now'
          ? instructions
          : t('nav.promptIn', { distance, instructions });
  say(text, { enabled: true });
}

/** The turn card and strip texts, or null when not navigating. */
export function navigationDisplay(imperial: boolean): NavDisplay | null {
  if ((state.phase !== 'navigating' && state.phase !== 'arrived') || !state.nav) return null;
  return navDisplay(
    state.nav,
    imperial,
    { arrived: t('nav.arrived'), rerouting: t('nav.rerouting'), destination: t('nav.destination') },
    state.destination?.name ?? '',
  );
}
