import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions } from 'react-native';
import { colors, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { FormError } from '@/shared/ui/FormError';
import { Screen } from '@/shared/ui/Screen';
import { MemoryArtwork, MemoryAttribution, MemoryMetadata, MemoryStatus } from '../components/MemoryPresentation';
import { MemoryPlayer } from '../components/MemoryPlayer';
import { useMemoryDetail } from '../hooks/useMemoryDetail';

export function MemoryDetailScreen() {
  const { tripId, memoryId } = useLocalSearchParams<{ tripId: string; memoryId: string }>();
  return <MemoryDetail key={`${tripId}:${memoryId}`} tripId={tripId} memoryId={memoryId} />;
}

function MemoryDetail({ tripId, memoryId }: { tripId: string; memoryId: string }) {
  const router = useRouter();
  const [playing, setPlaying] = useState(false);
  const detail = useMemoryDetail(tripId, memoryId, !playing);
  const { memory } = detail;
  const { width } = useWindowDimensions();
  const artworkWidth = width - spacing.lg * 2;
  const refresh = () => {
    detail.resetPolling();
    void detail.refresh();
  };

  return (
    <Screen scroll edges={['bottom', 'left', 'right']}>
      {detail.error || detail.pollError || detail.pollExpired ? (
        <>
          <FormError error={detail.error} />
          {detail.pollError ? <Text style={styles.muted}>{detail.pollError}</Text> : null}
          {detail.pollExpired ? <Text style={styles.muted}>Automatic render updates paused.</Text> : null}
          <Button title="Refresh memory" variant="secondary" onPress={refresh} />
        </>
      ) : null}
      {!memory && !detail.error ? <ActivityIndicator accessibilityLabel="Loading memory" color={colors.primary} /> : null}
      {memory ? (
        <>
          <Text accessibilityRole="header" style={styles.title}>{memory.title}</Text>
          <MemoryArtwork memory={memory} width={artworkWidth} height={artworkWidth * 9 / 16} />
          <MemoryStatus memory={memory} />
          <MemoryMetadata memory={memory} />
          <MemoryAttribution music={memory.music} />
          {memory.status === 'ready' ? <Button title="Play video" onPress={() => setPlaying(true)} /> : null}
          {memory.status === 'failed' ? (
            <>
              {memory.render_error ? <Text style={styles.error}>{memory.render_error.message}</Text> : null}
              <Button title="Create a new memory" onPress={() => router.dismissTo({ pathname: '/trips/[tripId]/memories', params: { tripId, create: '1' } })} />
            </>
          ) : null}
          {playing ? <MemoryPlayer memory={memory} onClose={() => setPlaying(false)} /> : null}
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { ...typography.heading, color: colors.text },
  muted: { ...typography.body, color: colors.textMuted },
  error: { ...typography.body, color: colors.danger },
});
