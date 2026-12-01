import { useEvent } from 'expo';
import { useVideoPlayer, VideoView, type VideoSourceObject } from 'expo-video';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, AppState, Modal, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { isPrivateMediaSessionOpen, subscribeToPrivateMediaGeneration } from '@/shared/media/privateMediaLifecycle';
import { isProtectedAssetError } from '@/shared/media/protectedAssetTypes';
import { colors, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { Screen } from '@/shared/ui/Screen';
import { useVisibleEffect } from '../hooks/useVisibleEffect';
import { preparePlayback } from '../playback';
import type { TripMemory } from '../types';
import { MemoryArtwork, MemoryAttribution } from './MemoryPresentation';

export function MemoryPlayer({ memory, onClose }: { memory: TripMemory; onClose: () => void }) {
  const { id, trip_id: tripId } = memory;
  const { width } = useWindowDimensions();
  const [requested, setRequested] = useState(true);
  const [source, setSource] = useState<VideoSourceObject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mediaOpen = useSyncExternalStore(subscribeToPrivateMediaGeneration, isPrivateMediaSessionOpen);

  useVisibleEffect(useCallback(() => {
    const controller = new AbortController();
    setError(null);
    void preparePlayback(tripId, id, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setSource(value);
      },
      (failure) => {
        if (controller.signal.aborted || (isProtectedAssetError(failure) && failure.kind === 'cancelled')) return;
        setError(isProtectedAssetError(failure) ? failure.message : 'The video could not be loaded.');
        setRequested(false);
      },
    );
    return () => {
      controller.abort();
      setSource(null);
    };
  }, [id, tripId]), requested && mediaOpen);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setRequested(false);
    });
    return () => subscription.remove();
  }, []);

  const playerWidth = width - spacing.lg * 2;

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <Screen footer={<Button title="Done" variant="secondary" onPress={onClose} />}>
        <Text accessibilityRole="header" style={styles.title}>{memory.title}</Text>
        <View style={styles.stage}>
          {source && mediaOpen ? (
            <NativeMemoryVideo
              source={source}
              memory={memory}
              width={playerWidth}
              onFailure={() => {
                setSource(null);
                setRequested(false);
                setError('The video could not be played. Check your connection and try again.');
              }}
            />
          ) : (
            <>
              <MemoryArtwork memory={memory} width={playerWidth} height={playerWidth * 9 / 16} />
              {requested && mediaOpen ? <ActivityIndicator accessibilityLabel="Loading video" color={colors.primary} /> : null}
            </>
          )}
        </View>
        <MemoryAttribution music={memory.music} />
        {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
        {!requested && !source ? (
          <Button title={error ? 'Try playback again' : 'Play video'} disabled={!mediaOpen} onPress={() => setRequested(true)} />
        ) : null}
      </Screen>
    </Modal>
  );
}

function NativeMemoryVideo({ source, memory, width, onFailure }: {
  source: VideoSourceObject;
  memory: TripMemory;
  width: number;
  onFailure: () => void;
}) {
  const player = useVideoPlayer(source, (instance) => {
    instance.staysActiveInBackground = false;
    instance.allowsExternalPlayback = false;
    instance.play();
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [firstFrame, setFirstFrame] = useState(false);

  useEffect(() => {
    if (status === 'error') onFailure();
  }, [onFailure, status]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') player.pause();
    });
    const unsubscribe = subscribeToPrivateMediaGeneration(() => {
      if (!isPrivateMediaSessionOpen()) player.pause();
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, [player]);

  const height = width * 9 / 16;

  return (
    <View style={{ width, height }}>
      <VideoView
        player={player}
        nativeControls
        fullscreenOptions={{ enable: false }}
        contentFit="contain"
        style={StyleSheet.absoluteFill}
        onFirstFrameRender={() => setFirstFrame(true)}
      />
      {!firstFrame ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <MemoryArtwork memory={memory} width={width} height={height} />
          <ActivityIndicator accessibilityLabel="Loading video" color={colors.background} style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { ...typography.heading, color: colors.text },
  stage: { flex: 1, gap: spacing.md, justifyContent: 'center' },
  error: { ...typography.body, color: colors.danger },
});
