import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { invalidateProtectedAsset } from '@/shared/media/protectedAssetStore';
import { colors, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { FormError } from '@/shared/ui/FormError';
import { Screen } from '@/shared/ui/Screen';
import { TextField } from '@/shared/ui/TextField';
import { deleteMemory, renameMemory, setMemoryShare } from '../api';
import { MemoryDownload } from '../components/MemoryDownload';
import { MemoryArtwork, MemoryAttribution, MemoryMetadata, MemoryStatus } from '../components/MemoryPresentation';
import { MemoryPlayer } from '../components/MemoryPlayer';
import { MemoryShareControls } from '../components/MemoryShareControls';
import { MEMORY_TITLE_MAX_LENGTH } from '../createMemoryInput';
import { useMemoryDetail } from '../hooks/useMemoryDetail';
import { memoryPosterKey } from '../posterCache';

export function MemoryDetailScreen() {
  const { tripId, memoryId } = useLocalSearchParams<{ tripId: string; memoryId: string }>();
  return <MemoryDetail key={`${tripId}:${memoryId}`} tripId={tripId} memoryId={memoryId} />;
}

function MemoryDetail({ tripId, memoryId }: { tripId: string; memoryId: string }) {
  const router = useRouter();
  const [playing, setPlaying] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const detail = useMemoryDetail(tripId, memoryId, !playing);
  const { memory } = detail;
  const { width } = useWindowDimensions();
  const artworkWidth = width - spacing.lg * 2;
  const refresh = () => {
    detail.resetPolling();
    void detail.refresh();
  };

  const confirmDelete = () => Alert.alert(
    'Delete memory video?',
    'This video and its public link will be permanently removed.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete video', style: 'destructive', onPress: () => void detail.mutate(async (signal) => {
        await deleteMemory(tripId, memoryId, signal);
        if (signal.aborted) return;
        void invalidateProtectedAsset(memoryPosterKey(tripId, memoryId));
        router.dismissTo({ pathname: '/trips/[tripId]/memories', params: { tripId } });
      }) },
    ],
  );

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
          {memory.can_download ? <MemoryDownload tripId={tripId} memoryId={memoryId} disabled={detail.busy} /> : null}
          <MemoryShareControls
            key={memory.share.url ?? 'disabled'}
            memory={memory}
            busy={detail.busy}
            onChange={(enabled) => void detail.mutate(async (signal) => {
              const share = await setMemoryShare(tripId, memoryId, enabled, signal);
              if (!signal.aborted) detail.setMemory((current) => current ? { ...current, share } : current);
            })}
          />
          {detail.actionError ? <Text accessibilityLiveRegion="polite" style={styles.error}>{detail.actionError.message}</Text> : null}
          {memory.can_manage && (
            <View style={styles.management}>
              {rename === null ? (
                <Button title="Rename video" variant="secondary" disabled={detail.busy} onPress={() => setRename(memory.title)} />
              ) : (
                <>
                  <TextField
                    label="Video title"
                    accessibilityLabel="Video title"
                    value={rename}
                    editable={!detail.busy}
                    maxLength={MEMORY_TITLE_MAX_LENGTH}
                    onChangeText={setRename}
                    error={detail.actionError?.fieldErrors?.title}
                  />
                  <Button
                    title="Save title"
                    loading={detail.busy}
                    disabled={!rename.trim()}
                    onPress={() => void detail.mutate(async (signal) => {
                      const updated = await renameMemory(tripId, memoryId, rename.trim(), signal);
                      if (!signal.aborted) {
                        detail.setMemory(updated);
                        setRename(null);
                      }
                    })}
                  />
                  <Button title="Cancel rename" variant="secondary" disabled={detail.busy} onPress={() => setRename(null)} />
                </>
              )}
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: detail.busy }} disabled={detail.busy} onPress={confirmDelete} style={styles.delete}>
                <Text style={styles.error}>Delete video</Text>
              </Pressable>
            </View>
          )}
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
  management: { gap: spacing.sm, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  delete: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
});
