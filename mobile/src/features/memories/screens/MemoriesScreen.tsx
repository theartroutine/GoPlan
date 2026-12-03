import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { FormError } from '@/shared/ui/FormError';
import { Screen } from '@/shared/ui/Screen';
import { CreateMemoryForm } from '../components/CreateMemoryForm';
import { MemoryArtwork, MemoryAttribution, MemoryMetadata, MemoryStatus } from '../components/MemoryPresentation';
import { useMemoryFeed } from '../hooks/useMemoryFeed';
import { useRenderPolling } from '../hooks/useRenderPolling';
import { mergeMemoryStatuses } from '../renderPolling';
import type { TripMemory } from '../types';

export function MemoriesScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  return <MemoryList key={tripId} tripId={tripId} />;
}

function MemoryList({ tripId }: { tripId: string }) {
  const router = useRouter();
  const { create } = useLocalSearchParams<{ create?: string }>();
  const [createPressed, setCreatePressed] = useState(false);
  const creating = createPressed || create === '1';
  const feed = useMemoryFeed(tripId, !creating);
  const { setMemories } = feed;
  const onStatusUpdates = useCallback((updates: TripMemory[]) => {
    setMemories((current) => mergeMemoryStatuses(current, updates));
  }, [setMemories]);
  const { pollError, pollExpired, resetPolling } = useRenderPolling(tripId, feed.memories, onStatusUpdates, !creating, feed.revokeAccess);
  const refresh = () => {
    resetPolling();
    feed.refresh();
  };
  const feedError = feed.error?.mode === 'more' ? null : feed.error;
  const closeCreate = () => {
    setCreatePressed(false);
    if (create === '1') router.setParams({ create: undefined });
  };

  return (
    <Screen
      edges={['bottom', 'left', 'right']}
      footer={<Button title="Create memory" onPress={() => setCreatePressed(true)} />}
    >
      {creating ? (
        <CreateMemoryForm
          tripId={tripId}
          onClose={closeCreate}
          onCreated={(memory) => {
            feed.insert(memory);
            closeCreate();
          }}
        />
      ) : null}
      <FlatList
        data={feed.memories}
        keyExtractor={(memory) => memory.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={feed.loading === 'refresh'} onRefresh={refresh} />}
        onEndReachedThreshold={0.4}
        onEndReached={feed.error || !feed.hasMore ? undefined : feed.loadMore}
        ListHeaderComponent={
          feedError || pollError || pollExpired ? (
            <View style={styles.section}>
              {feedError ? <FormError error={{ kind: 'message', message: feedError.message }} /> : null}
              {pollError ? <Text style={styles.empty}>Could not update render progress. {pollError}</Text> : null}
              {pollExpired ? <Text style={styles.empty}>Automatic render updates paused. Refresh to check again.</Text> : null}
              <Button title="Refresh memories" onPress={refresh} variant="secondary" />
            </View>
          ) : null
        }
        ListEmptyComponent={
          feed.loaded ? <Text style={styles.empty}>No memory videos yet.</Text>
            : !feed.error ? <ActivityIndicator accessibilityLabel="Loading memories" color={colors.primary} /> : null
        }
        ListFooterComponent={
          feed.loading === 'more' ? <ActivityIndicator accessibilityLabel="Loading more memories" color={colors.primary} />
            : feed.error?.mode === 'more'
              ? <View style={styles.section}><FormError error={{ kind: 'message', message: feed.error.message }} /><Button title="Retry loading more" onPress={feed.loadMore} variant="secondary" /></View>
              : null
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${item.title}`}
              onPress={() => router.push(`/trips/${tripId}/memories/${item.id}`)}
              style={styles.row}
            >
              <MemoryArtwork memory={item} width={96} height={64} />
              <View style={styles.copy}>
                <Text style={styles.title}>{item.title}</Text>
                <MemoryStatus memory={item} />
                <MemoryMetadata memory={item} />
              </View>
            </Pressable>
            <MemoryAttribution music={item.music} />
            {item.status === 'failed' ? (
              <View style={styles.section}>
                {item.render_error ? <FormError error={{ kind: 'message', message: item.render_error.message }} /> : null}
                <Button title="Create a new memory" variant="secondary" onPress={() => setCreatePressed(true)} />
              </View>
            ) : null}
          </View>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.md, paddingBottom: spacing.md },
  section: { gap: spacing.sm },
  empty: { ...typography.body, color: colors.textMuted, textAlign: 'center' },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.lg, padding: spacing.md, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  copy: { flex: 1, gap: spacing.xs },
  title: { ...typography.body, fontWeight: '600', color: colors.text },
});
