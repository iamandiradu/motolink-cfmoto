/**
 * Lab: MotoLink's own navigation. Search a place, plan a route from here,
 * start, and follow the turns on the dash (with the turn card switched on)
 * and by voice. Lives outside the tabs because it is an experiment.
 */
import { useState } from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';

import { useAppState } from '../app-state/store';
import { useT } from '../i18n';
import { formatDistance, formatEta } from '../navigation/format';
import {
  chooseDestination,
  navigationDisplay,
  searchPlaces,
  startNavigation,
  stopNavigation,
  useNavigation,
} from '../navigation/session';
import { Body, Button, Card, Label, Screen, colors } from '../ui/kit';

export default function NavigateScreen() {
  const t = useT();
  const nav = useNavigation();
  const imperial = useAppState((s) => s.settings.units === 'imperial');
  const turnCard = useAppState((s) => s.settings.lab.turnCard);
  const [query, setQuery] = useState('');
  const display = navigationDisplay(imperial);
  const following = nav.phase === 'navigating' || nav.phase === 'arrived';

  return (
    <Screen>
      {following && display ? (
        <Card title={nav.destination?.name ?? t('nav.destination')}>
          <Text style={styles.big}>{display.card.big}</Text>
          <Text style={styles.line}>{display.card.line1}</Text>
          <Body dim>{display.card.line2}</Body>
          {!turnCard ? <Body dim>{t('nav.turnCardOff')}</Body> : null}
          <Button label={t('nav.stop')} kind="danger" onPress={stopNavigation} />
        </Card>
      ) : null}

      {nav.phase === 'ready' && nav.nav ? (
        <Card title={nav.destination?.name ?? t('nav.destination')}>
          <Body>
            {t('nav.summary', {
              distance: formatDistance(nav.nav.route.distanceM, imperial),
              time: formatEta(nav.nav.route.durationS),
            })}
          </Body>
          <Body dim>{t('nav.startHint')}</Body>
          <Button label={t('nav.start')} onPress={startNavigation} />
          <Button label={t('nav.cancel')} kind="plain" onPress={stopNavigation} />
        </Card>
      ) : null}

      {!following && nav.phase !== 'ready' ? (
        <Card title={t('nav.searchTitle')}>
          <Label>{t('nav.where')}</Label>
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => void searchPlaces(query)}
            placeholder={t('nav.placeholder')}
            placeholderTextColor={colors.dim}
            returnKeyType="search"
            autoCorrect={false}
            style={styles.input}
          />
          <Button
            label={nav.phase === 'searching' ? t('nav.searching') : t('nav.search')}
            disabled={nav.phase === 'searching' || !query.trim()}
            onPress={() => void searchPlaces(query)}
          />
          {nav.phase === 'planning' ? <Body dim>{t('nav.planning')}</Body> : null}
          {nav.results.map((place) => (
            <Button
              key={`${place.latitude},${place.longitude},${place.name}`}
              label={place.address ? `${place.name} · ${place.address}` : place.name}
              kind="plain"
              disabled={nav.phase === 'planning'}
              onPress={() => void chooseDestination(place)}
            />
          ))}
        </Card>
      ) : null}

      {nav.error ? <Text style={styles.error}>{nav.error}</Text> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  big: { color: colors.text, fontSize: 40, fontWeight: '800' },
  line: { color: colors.text, fontSize: 18, fontWeight: '600', marginVertical: 6 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: 15,
    marginBottom: 8,
  },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20, marginHorizontal: 16 },
});
