import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import { AuthenticatedImage } from '@/shared/media/AuthenticatedImage';
import { colors, radii, spacing, typography } from '@/shared/theme/tokens';
import { memoryAssetPath } from '../api';
import { memoryPosterGroup, memoryPosterKey } from '../posterCache';
import type { MemoryMusic, TripMemory } from '../types';

const posterVariant = { name: 'memory-poster', bucket: 'medium', maxBytes: 8 * 1024 * 1024 } as const;
const statusLabels: Readonly<Record<string, string>> = {
  queued: 'Queued',
  rendering: 'Rendering',
  ready: 'Ready',
  failed: 'Failed',
};

export function MemoryArtwork({ memory, width, height }: { memory: TripMemory; width: number; height: number }) {
  if (memory.status === 'ready') {
    return (
      <AuthenticatedImage
        assetKey={memoryPosterKey(memory.trip_id, memory.id)}
        invalidationPrefix={memoryPosterGroup(memory.trip_id)}
        path={memoryAssetPath(memory.trip_id, memory.id, 'poster')}
        variant={posterVariant}
        width={width}
        height={height}
        contentFit="cover"
        accessibilityLabel={`Poster for ${memory.title}`}
      />
    );
  }

  return (
    <View style={[styles.placeholder, { width, height }]}>
      {memory.status === 'queued' || memory.status === 'rendering'
        ? <ActivityIndicator color={colors.primary} />
        : <Ionicons name="film-outline" size={28} color={colors.textMuted} />}
    </View>
  );
}

export function MemoryStatus({ memory }: { memory: TripMemory }) {
  const label = Object.hasOwn(statusLabels, memory.status) ? statusLabels[memory.status] : 'Status unavailable';
  return <Text style={styles.status} accessibilityLiveRegion="polite">{label}</Text>;
}

export function MemoryAttribution({ music }: { music: MemoryMusic }) {
  if (!music.title || !music.artist || !music.license || !music.license_url) {
    return <Text style={styles.caption}>Music attribution unavailable.</Text>;
  }
  return (
    <Text style={styles.caption}>
      {music.title} by {music.artist}{' · '}
      <Text
        accessibilityRole="link"
        style={styles.license}
        onPress={() => void Linking.openURL(music.license_url).catch(() => undefined)}
      >
        {music.license}
      </Text>
    </Text>
  );
}

export function MemoryMetadata({ memory }: { memory: TripMemory }) {
  const { duration_seconds: duration, source_photo_count: count, created_by: creator } = memory;
  return (
    <Text style={styles.caption}>
      {count} {count === 1 ? 'photo' : 'photos'}{duration === null ? '' : ` · ${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, '0')}`}
      {' · '}{creator.display_name}{memory.share.enabled ? ' · Public link on' : ''}
    </Text>
  );
}

const styles = StyleSheet.create({
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderRadius: radii.md,
  },
  status: { ...typography.label, color: colors.textMuted, marginTop: spacing.xxs },
  caption: { ...typography.caption, color: colors.textMuted },
  license: { color: colors.primary, textDecorationLine: 'underline' },
});
