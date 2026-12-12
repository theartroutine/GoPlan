import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, Share, StyleSheet, Text, View } from 'react-native';
import { colors, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import type { TripMemory } from '../types';

export function MemoryShareControls({ memory, busy, onChange }: {
  memory: TripMemory;
  busy: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const { enabled, url } = memory.share;

  const confirm = () => {
    if (enabled) {
      Alert.alert('Disable public link?', 'The existing link will stop working.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Disable link', style: 'destructive', onPress: () => onChange(false) },
      ]);
    } else {
      Alert.alert(
        'Enable public link?',
        'Anyone with the link can watch this video without signing in.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Enable link', onPress: () => onChange(true) },
        ],
      );
    }
  };

  if (!memory.can_manage && !enabled) return null;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>Public link</Text>
      <Text style={styles.text}>{enabled ? 'Enabled' : 'Disabled'}</Text>
      {enabled && url ? (
        <>
          <Text selectable style={styles.text}>{url}</Text>
          <Button
            title="Copy link"
            variant="secondary"
            disabled={busy}
            onPress={() => void Clipboard.setStringAsync(url).then(
              (copied) => setFeedback(copied ? 'Link copied.' : 'Could not copy the link.'),
              () => setFeedback('Could not copy the link.'),
            )}
          />
          <Button
            title="Share link"
            variant="secondary"
            disabled={busy}
            onPress={() => void Share.share({ url }).catch(() => setFeedback('Could not open the share sheet.'))}
          />
          {feedback ? <Text accessibilityLiveRegion="polite" style={styles.text}>{feedback}</Text> : null}
        </>
      ) : null}
      {memory.can_manage ? (
        <Button
          title={enabled ? 'Disable public link' : 'Enable public link'}
          variant="secondary"
          disabled={busy || (!enabled && memory.status !== 'ready')}
          onPress={confirm}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  heading: { ...typography.heading, color: colors.text },
  text: { ...typography.body, color: colors.textMuted },
});
