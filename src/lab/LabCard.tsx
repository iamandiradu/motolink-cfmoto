/**
 * Settings card for the lock-screen experiments: the probe (a big red switch),
 * MotoLink's own navigation, and the turn card on the dash. Each one can be
 * switched on its own, so all of them can be tried on one ride.
 */
import { router } from 'expo-router';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { changeLab } from '../app-state/controller';
import { useAppState } from '../app-state/store';
import { useT } from '../i18n';
import { Body, Button, Card, Choice, Label } from '../ui/kit';

export function LabCard() {
  const t = useT();
  const lab = useAppState((s) => s.settings.lab);
  const status = useAppState((s) => s.labStatus);
  if (Platform.OS !== 'ios') return null;
  const onOff = [
    { value: 'off' as const, label: t('lab.off') },
    { value: 'on' as const, label: t('lab.on') },
  ];

  return (
    <Card title={t('lab.title')}>
      <Body dim>{t('lab.body')}</Body>

      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: lab.probe }}
        accessibilityLabel={t('lab.probe')}
        onPress={() => changeLab({ probe: !lab.probe })}
        style={({ pressed }) => [styles.probe, lab.probe && styles.probeOn, pressed && styles.pressed]}>
        <Text style={styles.probeTitle}>{lab.probe ? t('lab.probeOn') : t('lab.probeOff')}</Text>
        <Text style={styles.probeSub}>{t('lab.probe')}</Text>
      </Pressable>
      <Body dim>{t('lab.probeBody')}</Body>
      {lab.probe && status ? (
        <View style={styles.status}>
          <Text style={styles.statusText} selectable>
            {status}
          </Text>
        </View>
      ) : null}

      <Label>{t('lab.navigation')}</Label>
      <Body dim>{t('lab.navigationBody')}</Body>
      <Choice
        value={lab.navigation ? 'on' : 'off'}
        onChange={(value) => changeLab({ navigation: value === 'on' })}
        options={onOff}
      />
      {lab.navigation ? <Button label={t('lab.openNavigation')} onPress={() => router.push('/navigate')} /> : null}

      <Label>{t('lab.turnCard')}</Label>
      <Body dim>{t('lab.turnCardBody')}</Body>
      <Choice
        value={lab.turnCard ? 'on' : 'off'}
        onChange={(value) => changeLab({ turnCard: value === 'on' })}
        options={onOff}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  probe: {
    marginTop: 12,
    marginBottom: 8,
    minHeight: 96,
    borderRadius: 16,
    borderWidth: 3,
    borderColor: '#e0242b',
    backgroundColor: '#3a0b0d',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
  },
  probeOn: { backgroundColor: '#e0242b', borderColor: '#ff6a6f' },
  pressed: { opacity: 0.8 },
  probeTitle: { color: '#ffffff', fontSize: 26, fontWeight: '800', letterSpacing: 1 },
  probeSub: { color: '#ffd9da', fontSize: 15, marginTop: 4 },
  status: { backgroundColor: '#1d2229', borderRadius: 8, padding: 10, marginBottom: 8 },
  statusText: { color: '#f2f5f8', fontSize: 13, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
});
