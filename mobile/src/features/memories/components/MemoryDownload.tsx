import { StyleSheet, Text, View } from 'react-native';
import { colors, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { useMemoryDownload } from '../hooks/useMemoryDownload';

export function MemoryDownload({ tripId, memoryId, disabled }: { tripId: string; memoryId: string; disabled: boolean }) {
  const { download, start, cancel } = useMemoryDownload(tripId, memoryId);

  return (
    <View style={styles.section}>
      {download?.stage === 'starting' || download?.stage === 'downloading' ? (
        <>
          <Text
            accessibilityRole="progressbar"
            accessibilityLabel="Video download progress"
            accessibilityValue={download.stage === 'downloading' && download.total
              ? { min: 0, max: 100, now: Math.floor(download.received / download.total * 100) }
              : undefined}
            style={styles.text}
          >
            {download.stage === 'starting' ? 'Preparing download…'
              : download.total ? `Downloading… ${Math.floor(download.received / download.total * 100)}%`
                : `Downloading… ${(download.received / 1024 ** 2).toFixed(1)} MB`}
          </Text>
          <Button title="Cancel download" variant="secondary" onPress={cancel} />
        </>
      ) : download?.stage === 'saving' || download?.stage === 'cancelling' ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {download.stage === 'saving' ? 'Saving to Photos…' : 'Cancelling download…'}
        </Text>
      ) : (
        <>
          <Button title="Download to Photos" variant="secondary" disabled={disabled} onPress={() => void start()} />
          {download?.stage === 'saved' ? <Text accessibilityLiveRegion="polite" style={styles.text}>Video saved to Photos.</Text> : null}
          {download?.stage === 'error' ? <Text accessibilityLiveRegion="polite" style={styles.error}>{download.message}</Text> : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  text: { ...typography.body, color: colors.textMuted },
  error: { ...typography.body, color: colors.danger },
});
